import { matchPlaceByText, toLocationText } from "@/lib/place-text";
import { readYahooRouteEndpoints } from "@/lib/yahoo-transit-route";
import { canHaveSegments, segmentPlaceName, segmentsOn } from "@/lib/work-segments";
import type { PlaceItem } from "@/services/notion/places";
import type { TravelMode } from "@/types/calendar";
import { annualLeaveHours, type WorkRecordItem } from "@/types/work";

/**
 * 勤務記録から作る勤務予定・通勤/出張移動の「あるべき姿」を決める純粋関数（docs/spec.md §46）。
 *
 * DB・外部APIは一切触らない。差分を取って実際に書くのは `services/work-sync/sync.ts`、
 * 手動調整済みかどうかの判定は `decide.ts`。
 */

export type WorkSyncSettings = {
  /** 勤務開始・終了・昼休み。0時からの分。 */
  startMinutes: number;
  endMinutes: number;
  lunchStartMinutes: number;
  lunchEndMinutes: number;
  /** 在宅扱いの勤務場所名。通勤の移動を作らない。 */
  remotePlaces: string[];
  /** 通常の出発地点（移動の既定の出発地）。無ければ通勤の移動は作れない。 */
  homeOrigin: string | null;
  timeZone: string;
};

/**
 * 勤務先・出張先ごとの既定（docs/spec.md §46・issue #1099）。時刻が null なら共通設定を使う。
 * 往路・復路の所要時間はここではなく `RouteLookup`（`WorkRouteDefault`）が持つ。
 */
export type WorkPlaceDefaults = {
  workEnabled: boolean;
  startMinutes: number | null;
  endMinutes: number | null;
  outboundEnabled: boolean;
  returnEnabled: boolean;
};

/** 勤務先の既定。`isTrip` は出張の行き先（`tripDestination()` の結果）かどうか。 */
export type PlaceDefaultsLookup = (key: string, isTrip: boolean) => WorkPlaceDefaults | null;

/**
 * その勤務記録だけの指定（`WorkRecordSetting`）。指定した項目は既定・共通設定より優先する。
 * 未指定（undefined）の項目は既定へ落ちる。`minutes` が null は「指定なし＝経路の既定」。
 */
export type WorkLegOverride = {
  enabled?: boolean;
  minutes?: number | null;
  /** 移動方法（issue #1447）。未指定は勤務先のデフォルトの方法。電車は公共交通のときだけ使う。 */
  mode?: TravelMode;
  /**
   * 選んだ「よく使う電車」（`WorkTrain.id`・issue #1347）。指定すると所要時間からの逆算ではなく、
   * 電車の出発時刻で移動を作る。時間帯の内訳のある記録では使わない。
   */
  trainId?: string | null;
};
export type WorkRecordOverride = {
  workEnabled?: boolean;
  startMinutes?: number | null;
  endMinutes?: number | null;
  /**
   * 期間の記録で日ごとに指定する勤務時間帯（YYYY-MM-DD → 0時からの分・issue #1342）。
   * 指定した日は `startMinutes`/`endMinutes` より優先する。記録の期間外の日付は無視する。
   * 往路は初日、復路は最終日の時間帯に合わせる。時間帯の内訳のある日は区切りが優先で使わない。
   */
  days?: Record<string, { start: number; end: number }>;
  outbound?: WorkLegOverride;
  return?: WorkLegOverride;
  /**
   * この指定を作ったときの勤務先（issue #1834）。往路・復路の所要時間・方法・電車は区間に
   * 依存するため、今の勤務先と違えば使わない。入力画面が「この勤務先向けに作った値」と
   * 分かっているときだけ付ける。印の無い旧い指定は従来どおり勤務先によらず使う。
   */
  place?: OverridePlace;
};

/** 指定を作ったときの勤務先。`key` は勤務場所、または出張の行き先。 */
export type OverridePlace = { key: string; isTrip: boolean };

/**
 * 指定の勤務先の印が、今の勤務先に当たるか。キーは画面（`resolveKey()`）とサーバー
 * （`tripDestination()`）で揺れうるため、候補（元の文字列・場所名など）のどれかが一致する、
 * または候補が `キー 住所` の形で始まれば同じ勤務先とみなす。
 */
export function placeMatches(
  place: OverridePlace,
  isTrip: boolean,
  candidates: readonly (string | null | undefined)[],
): boolean {
  if (place.isTrip !== isTrip) return false;
  const key = place.key.trim();
  return candidates.some((candidate) => {
    const text = candidate?.trim();
    if (!text) return false;
    return text === key || text.startsWith(`${key} `) || text.startsWith(`${key}　`);
  });
}

/** 往路・復路の区間に依存する指定（所要時間・方法・電車）を外す。反映のオン・オフは残す。 */
export function withoutLegDetails(override: WorkRecordOverride): WorkRecordOverride {
  const strip = (leg: WorkLegOverride | undefined): WorkLegOverride | undefined =>
    leg && leg.enabled !== undefined ? { enabled: leg.enabled } : undefined;
  const { outbound, return: back, ...rest } = override;
  const next: WorkRecordOverride = { ...rest };
  const out = strip(outbound);
  const ret = strip(back);
  if (out) next.outbound = out;
  if (ret) next.return = ret;
  return next;
}

/** 利用者が登録した電車（`WorkTrain`）。時刻は出発が0時からの分、到着は出発 + 所要分。 */
export type WorkTrainItem = {
  id: string;
  origin: string;
  destination: string;
  label: string;
  departMinutes: number;
  durationMinutes: number;
  /** 出発地→行き先ごとのデフォルト（issue #1371）。 */
  isDefault: boolean;
  /** Yahoo!乗換案内の経路テキスト（詳細）。 */
  note: string | null;
};
export type TrainLookup = (id: string) => WorkTrainItem | null;

export type PlanContext = {
  placeDefaults?: PlaceDefaultsLookup;
  override?: WorkRecordOverride | null;
  trains?: TrainLookup;
};

export type WorkRoute = { minutes: number; mode: TravelMode };
/** 方法を省略すると、その組のデフォルトの方法の行。指定したときは、その方法の行だけ（無ければ null）。 */
export type RouteLookup = (
  origin: string,
  destination: string,
  mode?: TravelMode,
) => WorkRoute | null;

export type ExpectedKind = "WORK" | "OUTBOUND" | "RETURN";

export type ExpectedItem = {
  kind: ExpectedKind;
  /** 勤務日 YYYY-MM-DD。往路は初日、復路は最終日の勤務日。 */
  date: string;
  /**
   * 同じ日・同じ種類の中の通し番号（0始まり）。時間帯の内訳（issue #1155）で1日に勤務予定・
   * 移動が複数できるときに分ける。内訳の無い記録は常に 0（従来の対応表の行と同じキー）。
   */
  seq: number;
  start: Date;
  end: Date;
  title: string;
  /** 勤務予定の場所（Googleの予定の location・issue #1319）。移動では使わない。 */
  location?: string;
  /** 勤務予定のメモ（勤務記録のメモ・issue #1446）。移動では使わない。 */
  description?: string;
  origin?: string;
  destination?: string;
  mode?: TravelMode;
  /** 「よく使う電車」の詳細（Yahoo!乗換案内の経路テキスト・issue #1465）。移動のメモ・出どころに使う。 */
  trainNote?: string;
};

/**
 * 電車の移動の出発地・目的地。経路の詳細から読めた駅名（「駅」付き）を使い、読めない側は
 * 勤務先・自宅の場所名のまま返す（issue #1829）。見出し（`title`）は登録キーのため変えない。
 */
export function trainLegPlaces(
  note: string | null | undefined,
  fallback: { origin: string; destination: string },
): { origin: string; destination: string } {
  const stations = note ? readYahooRouteEndpoints(note) : { origin: null, destination: null };
  return {
    origin: stations.origin ?? fallback.origin,
    destination: stations.destination ?? fallback.destination,
  };
}

export type MissingRoute = { origin: string | null; destination: string };

export type PlanResult = {
  items: ExpectedItem[];
  missingRoutes: MissingRoute[];
  /**
   * 選ばれているのに見つからない（削除された・出発地/行き先が合わない）電車のID。
   * 黙って所要時間の逆算に戻すと電車の時刻のつもりで見てしまうため、呼び出し側が知らせる。
   */
  missingTrains: string[];
  /**
   * 電車が見つからないため作り直さない区分（issue #1759）。呼び出し側はこの区分の生成物を
   * 今のまま残す（削除も更新もしない）。電車を消しただけで既存の移動が所要時間の時刻へ
   * 書き換わったり消えたりしないようにするため。
   */
  keepKinds?: ("OUTBOUND" | "RETURN")[];
};

/** 期間の勤務記録で一度に展開する日数の上限。壊れた期間で大量に作らないため。 */
const MAX_DAYS = 31;

/** 勤務の時間帯（0時からの分）。勤務しない日・決められない日は null。 */
export function workWindow(
  record: Pick<WorkRecordItem, "companyHoliday" | "annualLeave">,
  settings: Pick<
    WorkSyncSettings,
    "startMinutes" | "endMinutes" | "lunchStartMinutes" | "lunchEndMinutes"
  >,
): { start: number; end: number } | null {
  const { startMinutes: start, endMinutes: end } = settings;
  if (end <= start) return null;
  if (record.companyHoliday) return null;

  const leave = record.annualLeave;
  if (!leave) return { start, end };

  const hours = annualLeaveHours(leave);
  if (hours !== null) {
    // 時間休は終了側から差し引く（早退扱い）。位置が分からないため暫定の規則。
    const shortened = end - Math.round(hours * 60);
    return shortened > start ? { start, end: shortened } : null;
  }
  if (leave.includes("半")) {
    if (leave.includes("午前")) return { start: settings.lunchEndMinutes, end };
    if (leave.includes("午後")) return { start, end: settings.lunchStartMinutes };
    return null;
  }
  // 全休
  return null;
}

/** 出張の行き先。場所DBの名前へ照合でき（`名前 住所` でも可）れば場所名、なければタイトルそのまま。 */
export function tripDestination(title: string, places: PlaceItem[]): string {
  return matchPlaceByText(title, places)?.name ?? title.trim();
}

/**
 * 移動の出発地・目的地へ入れる文字列。場所DBに当たれば `名前 住所`、当たらなければ元のまま。
 * 既定の移動時間（`WorkRouteDefault`）の引き当てキーは変えないため、`lookup` には使わない。
 */
export function placeLocationText(text: string, places: PlaceItem[]): string {
  const place = matchPlaceByText(text, places);
  return place ? toLocationText(place.name, place.address) : text;
}

/**
 * 勤務予定の場所（issue #1319）。Morrow など他のアプリが勤務の場所を読めるよう、Googleの予定の
 * location へ入れる。在宅扱いの勤務場所は自宅（既定の出発地）にいるため自宅の場所にし、
 * 自宅が未設定なら勤務場所の名前のまま。場所DBに当たれば `名前 住所` になる。
 */
export function workLocationText(
  name: string | null,
  isTrip: boolean,
  settings: Pick<WorkSyncSettings, "remotePlaces" | "homeOrigin">,
  places: PlaceItem[],
): string | undefined {
  const place = name?.trim();
  if (!place) return undefined;
  const home = settings.homeOrigin?.trim();
  if (!isTrip && settings.remotePlaces.includes(place) && home) {
    return placeLocationText(home, places);
  }
  return placeLocationText(place, places);
}

/** `YYYY-MM-DD` の並び。UTCで数える（時刻を持たない）。 */
export function enumerateDates(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const last = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(last.getTime())) return dates;
  while (cursor <= last && dates.length < MAX_DAYS) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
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

/** タイムゾーンの YYYY-MM-DD の minutes 分（0時から）にあたる時刻。 */
export function zonedTime(dateKey: string, minutes: number, timeZone: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  const guess = Date.UTC(year, month - 1, day, 0, minutes);
  const first = offsetMinutes(timeZone, new Date(guess));
  let result = guess - first * 60_000;
  const second = offsetMinutes(timeZone, new Date(result));
  if (second !== first) result = guess - second * 60_000;
  return new Date(result);
}

/** 電車（時刻指定）を使える方法か。方法が未指定の記録（以前の保存）は従来どおり使える。 */
function usesTrain(mode: TravelMode | undefined): boolean {
  return mode === undefined || mode === "PUBLIC_TRANSIT";
}

/** Googleの予定の説明の上限（約8,192文字）に収める。超えると同期が失敗し更新が止まるため。 */
const MAX_DESCRIPTION_LENGTH = 8000;

/** 勤務予定の説明（勤務記録のメモ・issue #1446）。空なら undefined。控えにも切った後の値が入る。 */
export function workDescription(memo: string | null): string | undefined {
  const text = memo?.trim();
  return text ? text.slice(0, MAX_DESCRIPTION_LENGTH) : undefined;
}

/** 半休・時間休か。勤務する時間帯を記録ごとに指定できるのはこの場合だけ。 */
function isPartialLeaveName(leave: string | null): boolean {
  return Boolean(leave) && (annualLeaveHours(leave) !== null || leave!.includes("半"));
}

export function planWorkItems(
  record: WorkRecordItem,
  settings: WorkSyncSettings,
  places: PlaceItem[],
  lookup: RouteLookup,
  context: PlanContext = {},
): PlanResult {
  const items: ExpectedItem[] = [];
  const missingRoutes: MissingRoute[] = [];
  const missingTrains: string[] = [];
  const keepKinds: ("OUTBOUND" | "RETURN")[] = [];

  const trip = record.businessTrip;
  const destination = trip
    ? tripDestination(record.title, places)
    : (record.place?.trim() || null);

  // 前の勤務先向けに作った指定（印が今の勤務先と違う）は、区間に依存する項目を使わない
  // （Notionで勤務先を直した・設定の読み込み前に保存した等。issue #1834）。
  const stored = context.override ?? null;
  const override =
    stored?.place &&
    !placeMatches(stored.place, trip, [destination, trip ? record.title : record.place])
      ? withoutLegDetails(stored)
      : stored;
  const defaults = destination ? (context.placeDefaults?.(destination, trip) ?? null) : null;

  const effective: WorkSyncSettings = {
    ...settings,
    startMinutes: override?.startMinutes ?? defaults?.startMinutes ?? settings.startMinutes,
    endMinutes: override?.endMinutes ?? defaults?.endMinutes ?? settings.endMinutes,
  };
  const workEnabled = override?.workEnabled ?? defaults?.workEnabled ?? true;
  const outboundEnabled = override?.outbound?.enabled ?? defaults?.outboundEnabled ?? true;
  const returnEnabled = override?.return?.enabled ?? defaults?.returnEnabled ?? true;

  if (record.segments.length > 0 && canHaveSegments(record)) {
    return planSegmentedItems(record, settings, places, lookup, {
      window: workWindow(record, effective),
      dayWindows: override?.days ?? null,
      workEnabled,
      outboundEnabled,
      returnEnabled,
    });
  }

  // 半休・時間休は、記録ごとに指定された時間帯をそのまま勤務時間にする
  // （昼休みや終了側からの差し引きは、指定が無いときの既定の置き方）。
  const explicitWindow =
    isPartialLeaveName(record.annualLeave) &&
    override?.startMinutes != null &&
    override?.endMinutes != null &&
    override.endMinutes > override.startMinutes &&
    !record.companyHoliday
      ? { start: override.startMinutes, end: override.endMinutes }
      : null;
  const window = explicitWindow ?? workWindow(record, effective);

  const days = enumerateDates(record.startDate, record.endDate)
    .map((date) => ({ date, window: dayWindow(window, override?.days, date) }))
    .filter((day): day is { date: string; window: { start: number; end: number } } =>
      day.window !== null,
    );
  if (days.length === 0) return { items, missingRoutes, missingTrains, keepKinds };

  const label = trip ? "出張" : "勤務";
  const title = destination ? `${label}（${destination}）` : label;
  const location = workLocationText(destination, trip, settings, places);

  if (workEnabled) {
    for (const day of days) {
      items.push({
        kind: "WORK",
        date: day.date,
        seq: 0,
        start: zonedTime(day.date, day.window.start, settings.timeZone),
        end: zonedTime(day.date, day.window.end, settings.timeZone),
        title,
        location,
        description: workDescription(record.memo),
      });
    }
  }

  // 通勤・出張移動は、在宅でも場所未選択でもないときだけ。
  const commutes = Boolean(destination) && (trip || !settings.remotePlaces.includes(destination!));
  if (!commutes || !destination || (!outboundEnabled && !returnEnabled)) {
    return { items, missingRoutes, missingTrains, keepKinds };
  }

  const home = settings.homeOrigin?.trim() || null;
  const homeText = home ? placeLocationText(home, places) : null;
  const destinationText = placeLocationText(destination, places);
  if (!home) {
    missingRoutes.push({ origin: null, destination });
    return { items, missingRoutes, missingTrains, keepKinds };
  }

  /** 選んだ電車。見つからない・区間が違うときは null にして `missingTrains` へ挙げる。 */
  const pickTrain = (trainId: string | null | undefined, origin: string, to: string) => {
    if (!trainId) return null;
    const train = context.trains?.(trainId) ?? null;
    if (train && train.origin === origin && train.destination === to) return train;
    missingTrains.push(trainId);
    return null;
  };

  // 出張は初日に往路、最終日に復路。出社は単日なので同じ日に両方。
  const first = days[0];
  const last = days[days.length - 1];

  if (outboundEnabled) {
    const chosen = override?.outbound?.mode;
    const route = lookup(home, destination, chosen);
    // 方法を指定したときは、行が無くても（手入力の所要時間でも）その方法で作る。
    const legMode: TravelMode = chosen ?? route?.mode ?? lookup(home, destination)?.mode ?? "PUBLIC_TRANSIT";
    const train = usesTrain(chosen) ? pickTrain(override?.outbound?.trainId, home, destination) : null;
    const minutes = override?.outbound?.minutes ?? route?.minutes ?? null;
    if (usesTrain(chosen) && override?.outbound?.trainId && !train) {
      // 選んだ電車が見つからない。所要時間で作り直さず、今の往路を残す（issue #1759）。
      keepKinds.push("OUTBOUND");
    } else if (train) {
      const departAt = zonedTime(first.date, train.departMinutes, settings.timeZone);
      items.push({
        kind: "OUTBOUND",
        date: first.date,
        seq: 0,
        start: departAt,
        end: new Date(departAt.getTime() + train.durationMinutes * 60_000),
        title: `${home} → ${destination}`,
        ...trainLegPlaces(train.note, { origin: homeText!, destination: destinationText }),
        mode: "PUBLIC_TRANSIT",
        ...(train.note ? { trainNote: train.note } : {}),
      });
    } else if (minutes) {
      const arrive = zonedTime(first.date, first.window.start, settings.timeZone);
      items.push({
        kind: "OUTBOUND",
        date: first.date,
        seq: 0,
        start: new Date(arrive.getTime() - minutes * 60_000),
        end: arrive,
        title: `${home} → ${destination}`,
        origin: homeText!,
        destination: destinationText,
        mode: legMode,
      });
    } else {
      missingRoutes.push({ origin: home, destination });
    }
  }

  if (returnEnabled) {
    const chosen = override?.return?.mode;
    const route = lookup(destination, home, chosen);
    const legMode: TravelMode = chosen ?? route?.mode ?? lookup(destination, home)?.mode ?? "PUBLIC_TRANSIT";
    const train = usesTrain(chosen) ? pickTrain(override?.return?.trainId, destination, home) : null;
    const minutes = override?.return?.minutes ?? route?.minutes ?? null;
    if (usesTrain(chosen) && override?.return?.trainId && !train) {
      keepKinds.push("RETURN");
    } else if (train) {
      const departAt = zonedTime(last.date, train.departMinutes, settings.timeZone);
      items.push({
        kind: "RETURN",
        date: last.date,
        seq: 0,
        start: departAt,
        end: new Date(departAt.getTime() + train.durationMinutes * 60_000),
        title: `${destination} → ${home}`,
        ...trainLegPlaces(train.note, { origin: destinationText, destination: homeText! }),
        mode: "PUBLIC_TRANSIT",
        ...(train.note ? { trainNote: train.note } : {}),
      });
    } else if (minutes) {
      const depart = zonedTime(last.date, last.window.end, settings.timeZone);
      items.push({
        kind: "RETURN",
        date: last.date,
        seq: 0,
        start: depart,
        end: new Date(depart.getTime() + minutes * 60_000),
        title: `${destination} → ${home}`,
        origin: destinationText,
        destination: homeText!,
        mode: legMode,
      });
    } else {
      missingRoutes.push({ origin: destination, destination: home });
    }
  }

  return { items, missingRoutes, missingTrains, keepKinds };
}

/** その日の勤務時間帯。日ごとの指定（`days`）があればそれを、無ければ記録全体の時間帯を使う。 */
function dayWindow(
  base: { start: number; end: number } | null,
  days: WorkRecordOverride["days"] | null | undefined,
  date: string,
): { start: number; end: number } | null {
  const own = days?.[date];
  return own && own.end > own.start ? own : base;
}

type SegmentFlags = {
  /** 内訳の無い日（期間の出張の途中の日）に使う、記録全体の勤務時間帯。 */
  window: { start: number; end: number } | null;
  /** 日ごとの指定（内訳の無い日だけ使う）。 */
  dayWindows: WorkRecordOverride["days"] | null;
  workEnabled: boolean;
  outboundEnabled: boolean;
  returnEnabled: boolean;
};

/**
 * 時間帯の内訳を持つ記録の勤務予定・移動（issue #1155・docs/spec.md §46）。
 *
 * 区切りごとに勤務予定を作り、移動は「いまいる場所」が変わるたびに1本作る。始まりは自宅で、
 * 在宅扱いの勤務場所は自宅とみなす（移動しない）。自宅以外へ向かう移動は往路として次の区切りの
 * 開始に着き、自宅へ戻る移動は復路として前の区切りの終了に出る。出張先どうし（大阪→京都）・
 * 勤務先どうしも往路として次の区切りの開始に着く。期間の出張は日をまたいでいる場所を持ち越し、
 * 最終日の終わりに自宅以外なら復路を作る。
 *
 * 記録ごとの指定（`WorkRecordOverride`）のうち勤務の時刻・所要時間は使わない（時刻は区切りが決め、
 * 1日に複数ある移動のどれの所要時間なのかが決まらないため）。反映のオン・オフだけ効かせる。
 * 所要時間は `WorkRouteDefault`（出発地→行き先）から引き、無ければ推測せず `missingRoutes` に挙げる。
 */
function planSegmentedItems(
  record: WorkRecordItem,
  settings: WorkSyncSettings,
  places: PlaceItem[],
  lookup: RouteLookup,
  flags: SegmentFlags,
): PlanResult {
  const items: ExpectedItem[] = [];
  const missingRoutes: MissingRoute[] = [];
  const counters = new Map<string, number>();
  const nextSeq = (date: string, kind: ExpectedKind) => {
    const key = `${date}|${kind}`;
    const seq = counters.get(key) ?? 0;
    counters.set(key, seq + 1);
    return seq;
  };

  const home = settings.homeOrigin?.trim() || null;
  const homeText = home ? placeLocationText(home, places) : null;

  type Stop = { date: string; minutes: number };
  /** いまいる場所。null は自宅（在宅扱いの勤務場所を含む）。 */
  let here: string | null = null;
  let lastEnd: Stop | null = null;

  const addLeg = (from: string | null, to: string | null, depart: Stop | null, arrive: Stop | null) => {
    const kind: ExpectedKind = to === null ? "RETURN" : "OUTBOUND";
    if (kind === "RETURN" ? !flags.returnEnabled : !flags.outboundEnabled) return;
    const origin = from ?? home;
    const destination = to ?? home;
    if (!origin || !destination) {
      // 出発地（自宅）が未設定。従来と同じく出発地なしの形で挙げる。
      missingRoutes.push({ origin: null, destination: (to ?? from)! });
      return;
    }
    const route = lookup(origin, destination);
    if (!route) {
      missingRoutes.push({ origin, destination });
      return;
    }
    let start: Date;
    let end: Date;
    let date: string;
    if (kind === "RETURN" && depart) {
      start = zonedTime(depart.date, depart.minutes, settings.timeZone);
      end = new Date(start.getTime() + route.minutes * 60_000);
      date = depart.date;
    } else if (arrive) {
      end = zonedTime(arrive.date, arrive.minutes, settings.timeZone);
      start = new Date(end.getTime() - route.minutes * 60_000);
      date = arrive.date;
    } else {
      return;
    }
    items.push({
      kind,
      date,
      seq: nextSeq(date, kind),
      start,
      end,
      title: `${origin} → ${destination}`,
      origin: from === null ? homeText! : placeLocationText(origin, places),
      destination: to === null ? homeText! : placeLocationText(destination, places),
      mode: route.mode,
    });
  };

  for (const date of enumerateDates(record.startDate, record.endDate)) {
    let segments = segmentsOn(record, date);
    // 期間の出張で内訳を入れていない日は、従来どおり記録の行き先で1日を通す。
    const window = dayWindow(flags.window, flags.dayWindows, date);
    if (segments.length === 0 && record.businessTrip && window) {
      segments = [
        {
          date,
          start: window.start,
          end: window.end,
          place: null,
          trip: true,
          destination: null,
        },
      ];
    }

    for (const segment of segments) {
      const name = segment.trip
        ? tripDestination(segmentPlaceName(segment, record.title), places)
        : segmentPlaceName(segment, record.title);
      if (flags.workEnabled) {
        items.push({
          kind: "WORK",
          date,
          seq: nextSeq(date, "WORK"),
          start: zonedTime(date, segment.start, settings.timeZone),
          end: zonedTime(date, segment.end, settings.timeZone),
          title: `${segment.trip ? "出張" : "勤務"}（${name}）`,
          location: workLocationText(name, segment.trip, settings, places),
          description: workDescription(record.memo),
        });
      }

      const location = !segment.trip && settings.remotePlaces.includes(name) ? null : name;
      if (location !== here) {
        addLeg(here, location, lastEnd, { date, minutes: segment.start });
        here = location;
      }
      lastEnd = { date, minutes: segment.end };
    }
  }
  if (here !== null) addLeg(here, null, lastEnd, null);

  // 同じ組の未設定は1回だけ案内する（往復・複数日で同じ組が何度も出る）。
  const seen = new Set<string>();
  const unique = missingRoutes.filter((route) => {
    const key = `${route.origin ?? ""}→${route.destination}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // 内訳のある記録は電車を選ばせない（どの移動の電車か決まらない）ため、missingTrains は常に空。
  return { items, missingRoutes: unique, missingTrains: [] };
}
