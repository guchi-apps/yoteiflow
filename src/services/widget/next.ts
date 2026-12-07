import { createCalendarDateUtils } from "@/components/calendar/item-layout";
import { addDays, parseDateKey, toDateKey } from "@/lib/calendar-range";
import { db } from "@/lib/db";
import { getNotionConnection } from "@/services/calendar/write-context";
import { listGarbageDaysInRange } from "@/services/notion/garbage";
import { createNotionClient } from "@/services/notion/client";
import { listWorkRecordsInRange } from "@/services/notion/work-logs";
import { hourInZone, infoDayFor, pickNextEvents, workLabel } from "@/services/widget/next-pick";
import { buildWidgetTasks } from "@/services/widget/tasks";
import { loadWidgetNextEvents } from "@/services/widget/schedule";
import { readWidgetCache, type WidgetFetchOptions, writeWidgetCache } from "@/services/widget/cache";
import type { WidgetNextEvent, WidgetNextPayload, WidgetSourceStatus } from "@/types/widget";

/**
 * iPhoneウィジェットの「次の予定」（docs/spec.md §28）。
 *
 * 予定（Google）と移動（DB）・タスク（Notion）・ゴミ出しと勤務先（Notion。8:00前は今日、以降は明日）を1枚にまとめる。取得元が
 * 3つに分かれるため、1つが落ちても他は出し、取得元ごとに状態（ok / 未接続 / 失敗）を返す。
 * 端末で「0件」と「取れなかった」を描き分けるため。
 * ゴミ出しは日付で絞るだけで時刻は出さない（収集時刻の補正〔#1156〕はカレンダー画面のもの）。
 */
export async function buildWidgetNext(
  userId: string,
  options: WidgetFetchOptions = {},
): Promise<WidgetNextPayload> {
  const now = new Date();
  const uiSetting = await db.uiSetting.findUnique({ where: { userId }, select: { timeZone: true } });
  const timeZone = uiSetting?.timeZone ?? "Asia/Tokyo";
  const utils = createCalendarDateUtils(timeZone);
  const todayKey = utils.todayKey();
  const tomorrowKey = toDateKey(addDays(parseDateKey(todayKey), 1));

  // ゴミ出し・勤務先は8:00前は今日、以降は明日（issue #1924）
  const infoDay = infoDayFor(hourInZone(now, timeZone));
  const infoKey = infoDay === "today" ? todayKey : tomorrowKey;

  const [eventsResult, tasksResult, tomorrow] = await Promise.all([
    loadWidgetNextEvents(userId, timeZone, todayKey, now, options).catch((error) => {
      console.error("[dayspan] widget next events failed:", error);
      return { events: [] as WidgetNextEvent[], status: "failed" as WidgetSourceStatus };
    }),
    buildWidgetTasks(userId, options).catch((error) => {
      console.error("[dayspan] widget next tasks failed:", error);
      return null;
    }),
    loadTomorrow(userId, timeZone, todayKey, infoKey, now, options),
  ]);

  const tasksStatus: WidgetSourceStatus = !tasksResult
    ? "failed"
    : tasksResult.unavailable === "notion_not_connected"
      ? "not_connected"
      : tasksResult.unavailable
        ? "failed"
        : "ok";

  return {
    timeZone,
    now: now.toISOString(),
    date: todayKey,
    tomorrow: tomorrowKey,
    // 済んだかどうかは持ち回さずここで決める
    events: pickNextEvents(eventsResult.events, now, todayKey, tomorrowKey),
    tasks: (tasksResult?.items ?? []).filter((item) => item.bucket !== "upcoming"),
    infoDay,
    garbage: tomorrow.garbage,
    work: tomorrow.work,
    status: {
      events: eventsResult.status,
      tasks: tasksStatus,
      garbage: tomorrow.garbageStatus,
      work: tomorrow.workStatus,
    },
  };
}

type Tomorrow = {
  garbage: string[];
  work: string | null;
  garbageStatus: WidgetSourceStatus;
  workStatus: WidgetSourceStatus;
};

async function loadTomorrow(
  userId: string,
  timeZone: string,
  todayKey: string,
  tomorrowKey: string,
  now: Date,
  options: WidgetFetchOptions,
): Promise<Tomorrow> {
  const cacheKey = { userId, view: "next" as const, dateKey: `${todayKey}:info:${tomorrowKey}`, timeZone };
  const cached = options.fresh ? null : readWidgetCache<Tomorrow>(cacheKey, now);
  if (cached) return cached;

  const connection = await getNotionConnection(userId);
  if (!connection) {
    return { garbage: [], work: null, garbageStatus: "not_connected", workStatus: "not_connected" };
  }

  const notion = createNotionClient(connection);
  const utils = createCalendarDateUtils(timeZone);
  const range = { from: tomorrowKey, to: tomorrowKey };
  // 時刻付きの収集日（例: 朝7時＝UTCでは前日）は、日付だけのNotionフィルタを1日に絞ると漏れる。
  // 前後1日ずつ広めに取り、明日かどうかは下の itemDateKey（設定タイムゾーン）で決める（issue #1897）
  const garbageRange = {
    from: toDateKey(addDays(parseDateKey(tomorrowKey), -1)),
    to: toDateKey(addDays(parseDateKey(tomorrowKey), 1)),
  };

  const [garbage, work] = await Promise.all([
    connection.garbageDataSourceId
      ? listGarbageDaysInRange(notion, connection, garbageRange).then(
          (items) => ({
            status: "ok" as const,
            // 時刻付きの収集日も日付で見る。品目名の重複は潰す
            titles: [
              ...new Set(items.filter((item) => utils.itemDateKey(item.date) === tomorrowKey).map((item) => item.title)),
            ],
          }),
          (error) => {
            console.error("[dayspan] widget next garbage failed:", error);
            return { status: "failed" as const, titles: [] as string[] };
          },
        )
      : { status: "not_connected" as const, titles: [] as string[] },
    connection.workDataSourceId
      ? listWorkRecordsInRange(notion, connection, range).then(
          (records) => {
            const record = records.find((r) => r.startDate <= tomorrowKey && tomorrowKey <= r.endDate);
            return { status: "ok" as const, label: record ? workLabel(record) : null };
          },
          (error) => {
            console.error("[dayspan] widget next work failed:", error);
            return { status: "failed" as const, label: null };
          },
        )
      : { status: "not_connected" as const, label: null },
  ]);

  const result: Tomorrow = {
    garbage: garbage.titles,
    work: work.label,
    garbageStatus: garbage.status,
    workStatus: work.status,
  };
  // 失敗した回は持ち回さない（次の更新で取り直す）
  if (garbage.status !== "failed" && work.status !== "failed") writeWidgetCache(cacheKey, result, now);
  return result;
}
