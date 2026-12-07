import type { WidgetNextEvent } from "@/types/widget";

/** 返す予定の最大件数。枠に入るだけ並べるのは端末側（`FittedRowList`）で、ここは上限だけ決める。 */
export const NEXT_EVENTS_LIMIT = 10;

/**
 * 「次の予定」に出す予定を選ぶ。
 *
 * - 今日の済んだ予定（終わりが `now` 以前）は出さない
 * - 今日の終日は出す（一日中これからのものとして扱う。`orderScheduleItems()` と同じ）
 * - 並びは開始日→終日を先頭→開始時刻。今日に残りが無ければ自然に明日の予定が先頭に来る
 * - 今日と明日以外は出さない
 */
export function pickNextEvents(
  events: WidgetNextEvent[],
  now: Date,
  todayKey: string,
  tomorrowKey: string,
): WidgetNextEvent[] {
  return events
    .filter((event) => event.date === todayKey || event.date === tomorrowKey)
    .filter((event) => event.allDay || event.end === null || new Date(event.end).getTime() > now.getTime())
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      // 予定はオフセット付き、移動はUTC表記のため、文字列ではなく時刻で比べる
      if (a.start && b.start) {
        const diff = new Date(a.start).getTime() - new Date(b.start).getTime();
        if (diff !== 0) return diff;
      }
      return a.title.localeCompare(b.title, "ja");
    })
    .slice(0, NEXT_EVENTS_LIMIT);
}

/** ゴミ出し・勤務先を今日の分に切り替える時刻の境（設定タイムゾーンの時）。8:00前は今日、以降は明日。 */
export const INFO_SWITCH_HOUR = 8;

/** 下部欄の対象日。`hour` は設定タイムゾーンでの現在の時（0〜23）。 */
export function infoDayFor(hour: number): "today" | "tomorrow" {
  return hour < INFO_SWITCH_HOUR ? "today" : "tomorrow";
}

/** 設定タイムゾーンでの現在の時（0〜23）。 */
export function hourInZone(now: Date, timeZone: string): number {
  const h = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone }).format(now);
  return Number(h) % 24;
}

/** 移動の見出し。交通手段の絵文字＋行き先。 */
export function travelWidgetTitle(mode: string, destination: string): string {
  const icon = mode === "CAR" ? "🚗" : mode === "WALK" ? "🚶" : mode === "PUBLIC_TRANSIT" ? "🚃" : "➡️";
  return `${icon} ${destination}`;
}

/** 明日の勤務先として出す文字。出張は行き先、年休・休みはその旨、通常は勤務場所。 */
export function workLabel(record: {
  title: string;
  place: string | null;
  businessTrip: boolean;
  annualLeave: string | null;
  companyHoliday: boolean;
}): string | null {
  if (record.businessTrip) return record.title ? `出張 ${record.title}` : "出張";
  if (record.annualLeave) return record.annualLeave === "全休" ? "年休" : `年休(${record.annualLeave})`;
  if (record.companyHoliday) return "休み";
  return record.place;
}
