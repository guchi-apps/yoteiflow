import { createCalendarDateUtils } from "@/components/calendar/item-layout";
import { db } from "@/lib/db";
import {
  guessActivity,
  type ActivityGuess,
  type GuessEvent,
  type GuessRecord,
  type GuessTravel,
} from "@/lib/activity-guess";
import { listDisplayPresets } from "@/services/activity/presets";
import { getActivityCalendarId } from "@/services/activity/settings";
import { getRunningActivity } from "@/services/activity/running";
import { loadEventsOnly } from "@/services/calendar/load";
import { listEvents } from "@/services/google-calendar/events";
import type { CalendarEventItem } from "@/types/calendar";

/** さかのぼって見る幅。前の記録・到着済みの移動・始まっている予定を拾える範囲。 */
const LOOKBACK_HOURS = 12;

/**
 * 記録画面に出す「今の活動」の推測（issue #1983）。
 *
 * 予定はGoogleから、移動・記録中・項目・勤務の自動生成予定はDBから読む。前の記録は保存先
 * カレンダー（表示オフでも）から読み、同じ時間帯を二重に作らない・前の記録と重ねないために使う。
 * 取れなかったものがあれば、推測しない（外れた推測を出すより出さないほうがよい）。
 */
export async function loadActivityGuess(userId: string, now: Date = new Date()): Promise<ActivityGuess | null> {
  const since = new Date(now.getTime() - LOOKBACK_HOURS * 3_600_000);

  const [running, presets, uiSetting, travels] = await Promise.all([
    getRunningActivity(userId),
    // 画面に出ている項目だけを候補にする。固定項目の投入は listActivityPresets の役目で、ここは読むだけ。
    listDisplayPresets(userId),
    db.uiSetting.findUnique({ where: { userId }, select: { timeZone: true } }),
    listGuessTravels(userId, { from: since, to: new Date(now.getTime() + 60_000) }),
  ]);
  if (presets.length === 0) return null;

  const [events, records] = await Promise.all([
    loadEventsOnly(userId, { timeMin: since.toISOString(), timeMax: new Date(now.getTime() + 60_000).toISOString() }),
    loadActivityRecords(userId, since, now),
  ]);
  if (events.errors.length > 0 || records === null) return null;

  const utils = createCalendarDateUtils(uiSetting?.timeZone ?? "Asia/Tokyo");

  return guessActivity({
    now,
    running,
    presets,
    travels,
    events: await toGuessEvents(userId, events.events),
    records,
    formatTime: (iso) => utils.formatTime(iso),
  });
}

/** 範囲にかかる移動。 */
export async function listGuessTravels(
  userId: string,
  range: { from: Date; to: Date },
): Promise<GuessTravel[]> {
  const rows = await db.travelPlan.findMany({
    where: { userId, departAt: { lte: range.to }, arriveAt: { gte: range.from } },
    select: { id: true, origin: true, destination: true, departAt: true, arriveAt: true },
  });
  return rows.map((row) => ({
    id: row.id,
    origin: row.origin,
    destination: row.destination,
    departAt: row.departAt.toISOString(),
    arriveAt: row.arriveAt.toISOString(),
  }));
}

/** 時刻のある予定だけを推測の材料にし、勤務の自動生成予定に印を付ける。 */
export async function toGuessEvents(userId: string, items: CalendarEventItem[]): Promise<GuessEvent[]> {
  const timed = items.filter((item) => !item.allDay && !(item.outcome ?? null));
  if (timed.length === 0) return [];

  const generated = await db.workGenerated.findMany({
    where: {
      userId,
      kind: "WORK",
      status: "ACTIVE",
      googleEventId: { in: timed.map((item) => item.id) },
    },
    select: { googleEventId: true },
  });
  const workIds = new Set(generated.map((row) => row.googleEventId));

  return timed.map((item) => ({
    id: item.id,
    title: item.title,
    start: item.start,
    end: item.end,
    workGenerated: workIds.has(item.id),
  }));
}

/** 保存先カレンダーにある終わった記録。未指定なら空（区別できないため）。取れなければ null。 */
async function loadActivityRecords(userId: string, since: Date, now: Date): Promise<GuessRecord[] | null> {
  const calendarId = await getActivityCalendarId(userId);
  if (!calendarId) return [];

  // 読み取りに resolveGoogleAccountForCalendar() は使わない（書き込み用で writeEnabled を要求する）。
  const setting = await db.calendarSetting.findFirst({
    where: { userId, calendarId },
    include: { googleAccount: true },
  });
  if (!setting) return [];

  try {
    const events = await listEvents(setting.googleAccount, calendarId, {
      timeMin: since.toISOString(),
      timeMax: now.toISOString(),
    });
    return events.flatMap((event) =>
      event.start?.dateTime && event.end?.dateTime && event.status !== "cancelled"
        ? [{ title: event.summary ?? "", start: event.start.dateTime, end: event.end.dateTime }]
        : [],
    );
  } catch (error) {
    console.error("[dayspan] activity guess records failed:", error);
    return null;
  }
}
