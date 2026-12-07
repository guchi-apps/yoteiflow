import { parseYahooRouteView } from "@/lib/yahoo-route-view";

/**
 * 記録中の移動（Yahoo!乗換案内の経路）を、ライブアクティビティの ContentState へ載せる形にする（issue #1923）。
 *
 * 純粋関数だけを置く（`node --test` で単体に動かすため、DB・サービスは読み込まない）。
 * 「いま乗車前か・乗車中か」「あと何分か」は端末が現在時刻から決めるので、ここでは乗る区間
 * （乗車駅・発車時刻・降車駅・到着時刻）を時刻順に並べて渡すだけにする。
 */

export type LiveActivityRide = {
  /** 乗車駅 */
  from: string;
  /** 降車駅 */
  to: string;
  /** 路線・行き先（読めなければ省く） */
  line?: string;
  /** 発車時刻（Unix秒） */
  dep: number;
  /** 到着時刻（Unix秒） */
  arr: number;
};

export type LiveActivityTransit = { rides: LiveActivityRide[] };

/** APNsの本文は4KBまで。乗換の多い経路でも収まるよう、乗る区間は先頭から最大8つにする。 */
export const MAX_RIDES = 8;
const MAX_NAME_LENGTH = 12;
const MAX_LINE_LENGTH = 16;
/** ContentState を含む本文の安全側の上限。超えたら transit を載せず従来の表示に縮退する。 */
export const MAX_TRANSIT_JSON_BYTES = 2500;

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function offsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    value("year"),
    value("month") - 1,
    value("day"),
    value("hour"),
    value("minute"),
    value("second"),
  );
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** タイムゾーンの壁時計 `年月日 + 0時から minutes 分` にあたる時刻（ミリ秒）。 */
function zonedMillis(
  year: number,
  month: number,
  day: number,
  minutes: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, 0, minutes);
  const first = offsetMinutes(timeZone, new Date(guess));
  let result = guess - first * 60_000;
  const second = offsetMinutes(timeZone, new Date(result));
  if (second !== first) result = guess - second * 60_000;
  return result;
}

function dayInZone(at: Date, timeZone: string): { year: number; month: number; day: number } {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(at)
    .split("-")
    .map(Number);
  return { year, month, day };
}

/**
 * 経路の原文の `HH:MM` を実際の時刻へ直す。日付は移動の出発日時（`departAt`）の日を起点にし、
 * 時刻が前へ戻ったら翌日へ繰り上げる（終電をまたぐ経路）。
 */
function createClock(departAt: Date, timeZone: string) {
  const base = dayInZone(departAt, timeZone);
  let dayShift = 0;
  let last = 0;
  return (time: string): number => {
    const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
    const resolve = () =>
      zonedMillis(base.year, base.month, base.day + dayShift, minutes, timeZone);
    let at = resolve();
    if (last === 0) {
      // 最初の時刻は出発日時の6時間以上前なら翌日の時刻とみなす（日付のずれを避ける）
      if (at < departAt.getTime() - 6 * 3_600_000) {
        dayShift += 1;
        at = resolve();
      }
    } else {
      while (at < last) {
        dayShift += 1;
        at = resolve();
      }
    }
    last = at;
    return at / 1000;
  };
}

/** 経路の原文から乗る区間を作る。経路として読めない・乗る区間が無いときは null。 */
export function buildLiveActivityTransit(
  routeDetail: string | null | undefined,
  departAt: Date,
  timeZone: string,
): LiveActivityTransit | null {
  if (!routeDetail) return null;
  const view = parseYahooRouteView(routeDetail);
  if (!view) return null;

  const toEpoch = createClock(departAt, timeZone);
  const rides: LiveActivityRide[] = [];

  for (let index = 0; index < view.legs.length; index += 1) {
    const leg = view.legs[index];
    const from = view.stations[index];
    let to = view.stations[index + 1];
    if (leg.walk || !from?.departTime || !to?.arriveTime) continue;
    // `[乗換不要]`（直通）の駅は降りないので、次の区間とまとめて1つの乗車にする
    while (
      to.tag === "乗換不要" &&
      view.legs[index + 1]?.walk === false &&
      view.stations[index + 2]?.arriveTime
    ) {
      index += 1;
      to = view.stations[index + 1];
    }
    if (!to.arriveTime) continue;
    const dep = toEpoch(from.departTime);
    const arr = toEpoch(to.arriveTime);
    const line = leg.names[0];
    rides.push({
      from: clip(from.name, MAX_NAME_LENGTH),
      to: clip(to.name, MAX_NAME_LENGTH),
      ...(line ? { line: clip(line, MAX_LINE_LENGTH) } : {}),
      dep,
      arr,
    });
    if (rides.length >= MAX_RIDES) break;
  }

  if (rides.length === 0) return null;
  const transit = { rides };
  // 念のための縮退。収まらない経路は載せず、従来の表示にする
  return Buffer.byteLength(JSON.stringify(transit)) > MAX_TRANSIT_JSON_BYTES ? null : transit;
}
