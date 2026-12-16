/**
 * 家を出た時刻（「移動」の記録を始めた時刻）から、乗る電車の変更を提案する判定（issue #1990・docs/spec.md §29）。
 *
 * DBにも外部APIにも触らない純粋関数だけを置く。時刻表は取りにいけないため、代わりの電車は
 * 登録済みの「よく使う電車」からだけ選び、移動の時刻をずれ分だけ動かすことはしない。
 */

import { isTravelRunning } from "@/lib/activity-guess";
import { buildLiveActivityTransit } from "@/lib/live-activity/transit";
import { trainLegPlaces, zonedTime, type WorkTrainItem } from "@/lib/work-sync/plan";
import { isYahooRouteText } from "@/lib/yahoo-transit-route";

const MINUTE = 60_000;

/** 紐づいていない記録で対象にする移動の出発時刻の範囲（記録の開始からの分）。 */
const PICK_BEFORE_MINUTES = 30;
const PICK_AFTER_MINUTES = 180;
/** 駅に着く時刻と電車がこれ以上離れていたら、別の移動の記録とみなして何も出さない。 */
const MAX_GAP_MINUTES = 180;
/** これ以上早く出たときだけ、早い電車を勧める。 */
const EARLY_THRESHOLD_MINUTES = 5;
/** 移動に含まれる徒歩として扱う上限。これを超える差は徒歩とみなさない。 */
const MAX_WALK_MINUTES = 90;
/** 発車前に家を出て、計算上の遅れがこれ以内なら、予定の電車に乗れたものとみなす。 */
const CAUGHT_LATE_MINUTES = 5;
/** 間に合わず候補も無い提案を、駅に着く見込みからこの分だけ出し続ける。 */
const NO_CANDIDATE_GRACE_MINUTES = 15;

export type DepartureRunning = { title: string; startedAt: string; travelId: string | null };

export type DepartureTravel = {
  id: string;
  mode: string;
  /** ISO 8601 */
  departAt: string;
  arriveAt: string;
  origin: string;
  destination: string;
  routeDetail: string | null;
  note: string | null;
};

/** 提案の対象にする移動。紐づいていればその移動、無ければ出発時刻が記録の開始にいちばん近い電車の移動。 */
export function pickDepartureTravel<T extends DepartureTravel>(
  running: DepartureRunning | null,
  travels: T[],
): T | null {
  if (!running || !isTravelRunning(running)) return null;
  if (running.travelId) {
    return travels.find((item) => item.id === running.travelId && item.mode === "PUBLIC_TRANSIT") ?? null;
  }
  const started = new Date(running.startedAt).getTime();
  let best: T | null = null;
  let bestGap = Infinity;
  for (const travel of travels) {
    if (travel.mode !== "PUBLIC_TRANSIT") continue;
    const offset = new Date(travel.departAt).getTime() - started;
    if (offset < -PICK_BEFORE_MINUTES * MINUTE || offset > PICK_AFTER_MINUTES * MINUTE) continue;
    if (Math.abs(offset) < bestGap) {
      best = travel;
      bestGap = Math.abs(offset);
    }
  }
  return best;
}

/** 紐づいていない記録で移動を探す範囲。 */
export function departurePickRange(startedAt: Date): { from: Date; to: Date } {
  return {
    from: new Date(startedAt.getTime() - PICK_BEFORE_MINUTES * MINUTE),
    to: new Date(startedAt.getTime() + PICK_AFTER_MINUTES * MINUTE),
  };
}

function minutesOfDay(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

function dateKey(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(at));
}

/**
 * 移動で乗る電車の発車・到着。経路の詳細があればそこから読み、無ければ移動の時刻が登録済みの電車と
 * 一致するときだけ移動の時刻を使う（所要時間から逆算した移動は、発車時刻が分からないので null）。
 */
export function readTrainTimes(
  travel: DepartureTravel,
  trains: WorkTrainItem[],
  timeZone: string,
): { depart: number; arrive: number } | null {
  const detail = travel.routeDetail || (isYahooRouteText(travel.note ?? "") ? travel.note : null);
  const rides = buildLiveActivityTransit(detail, new Date(travel.departAt), timeZone)?.rides;
  if (rides?.length) return { depart: rides[0].dep * 1000, arrive: rides[rides.length - 1].arr * 1000 };

  const depart = new Date(travel.departAt).getTime();
  const arrive = new Date(travel.arriveAt).getTime();
  const registered = trains.some(
    (train) =>
      train.departMinutes === minutesOfDay(depart, timeZone) &&
      train.durationMinutes === Math.round((arrive - depart) / MINUTE),
  );
  return registered ? { depart, arrive } : null;
}

/** 移動の時刻のうち、電車の前後に含まれている徒歩の分。 */
function includedWalk(travel: DepartureTravel, times: { depart: number; arrive: number }) {
  const clamp = (value: number) => {
    const minutes = Math.round(value / MINUTE);
    return minutes > 0 && minutes <= MAX_WALK_MINUTES ? minutes : 0;
  };
  return {
    before: clamp(times.depart - new Date(travel.departAt).getTime()),
    after: clamp(new Date(travel.arriveAt).getTime() - times.arrive),
  };
}

export type DepartureCandidate = { train: WorkTrainItem; depart: number; arrive: number };

export type DepartureSuggestion = {
  /** late＝予定の電車に間に合わない。early＝早く出たので前の電車に乗れる。 */
  status: "late" | "early";
  planned: { depart: number; arrive: number };
  /** 駅に着く見込み（記録の開始＋徒歩） */
  ready: number;
  walkMinutes: number;
  /** 登録済みの電車の代わり。無ければ null（late のときだけ起こる） */
  candidate: DepartureCandidate | null;
  /** この時刻以降は提案しない（乗車後に出し続けないため・issue #2010） */
  expiresAt: number;
};

/**
 * 代わりの電車の提案。間に合っていて早すぎもしないとき、提案の期限（`expiresAt`）を過ぎたときは null。
 *
 * `fallbackWalk` は移動に徒歩が含まれていないときに使う自宅（出発地）から駅までの分（勤務先別・共通設定）。
 */
export function suggestDepartureTrain(input: {
  running: DepartureRunning;
  travel: DepartureTravel;
  trains: WorkTrainItem[];
  fallbackWalk: number;
  timeZone: string;
  now: number;
}): DepartureSuggestion | null {
  const { running, travel, trains, timeZone, now } = input;
  const planned = readTrainTimes(travel, trains, timeZone);
  if (!planned) return null;

  const walkMinutes = includedWalk(travel, planned).before || input.fallbackWalk;
  // 画面の時刻は分単位なので、秒は切り捨てて比べる
  const leave = Math.floor(new Date(running.startedAt).getTime() / MINUTE) * MINUTE;
  const ready = leave + walkMinutes * MINUTE;
  if (Math.abs(ready - planned.depart) > MAX_GAP_MINUTES * MINUTE) return null;

  const plannedDay = dateKey(planned.depart, timeZone);
  const catchable = trains
    .map((train) => {
      const depart = zonedTime(plannedDay, train.departMinutes, timeZone).getTime();
      return { train, depart, arrive: depart + train.durationMinutes * MINUTE };
    })
    .filter((item) => item.depart >= ready && item.depart !== planned.depart)
    .sort((a, b) => a.depart - b.depart);

  const base = { planned, ready, walkMinutes };
  if (ready > planned.depart) {
    const next = catchable.find((item) => item.depart <= planned.depart + MAX_GAP_MINUTES * MINUTE) ?? null;
    // 発車前に出て遅れがわずかなら乗れた可能性が高い。発車後に出た人は確実に乗れていない
    const caught = leave < planned.depart && ready - planned.depart <= CAUGHT_LATE_MINUTES * MINUTE;
    const expiresAt = caught
      ? planned.depart
      : (next?.depart ?? ready + NO_CANDIDATE_GRACE_MINUTES * MINUTE);
    return now < expiresAt ? { ...base, status: "late", candidate: next, expiresAt } : null;
  }
  const plannedLeave = planned.depart - walkMinutes * MINUTE;
  if (leave > plannedLeave - EARLY_THRESHOLD_MINUTES * MINUTE) return null;
  const earlier = catchable.find((item) => item.depart < planned.depart) ?? null;
  return earlier && now < earlier.depart
    ? { ...base, status: "early", candidate: earlier, expiresAt: earlier.depart }
    : null;
}

/** 代わりの電車へ差し替えたあとの移動の値。移動に含まれていた徒歩は前後に残す。 */
export function applyDepartureTrain(
  travel: DepartureTravel,
  planned: { depart: number; arrive: number },
  candidate: DepartureCandidate,
): { origin: string; destination: string; departAt: string; arriveAt: string; routeDetail: string | null } {
  const { train } = candidate;
  // 詳細の無い電車に徒歩を足すと、次に発車時刻を読めなくなる
  const walk = train.note ? includedWalk(travel, planned) : { before: 0, after: 0 };
  return {
    ...trainLegPlaces(train.note, { origin: travel.origin, destination: travel.destination }),
    departAt: new Date(candidate.depart - walk.before * MINUTE).toISOString(),
    arriveAt: new Date(candidate.arrive + walk.after * MINUTE).toISOString(),
    routeDetail: train.note,
  };
}
