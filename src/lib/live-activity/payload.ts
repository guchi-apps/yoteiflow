/**
 * ライブアクティビティ（iOSアプリ・issue #971）へ送るAPNsの本文と、送り分けの判定。
 *
 * このファイルは他のモジュールを読み込まない（`node --test` で単体に動かすため）。
 */

/** Swift側の `RecordingActivityAttributes`（ios/Shared/ActivityAttributes.swift）の型名と揃える。 */
export const LIVE_ACTIVITY_ATTRIBUTES_TYPE = "RecordingActivityAttributes";

/**
 * ContentState。時刻は **Unix秒の数値** で持つ。
 * ActivityKit は既定の JSONDecoder で復号するため、Date をISO文字列で送ると復号に失敗して
 * 更新が無視され、Unix秒を Date として読ませると31年ずれる。Swift側は
 * `Date(timeIntervalSince1970:)` に直す。
 */
export type LiveActivityContentState = {
  title: string;
  startedAtEpoch: number;
  /** 記録に紐づく移動の乗る区間（乗換案内の経路があるときだけ・issue #1923）。 */
  transit?: LiveActivityTransit;
};

/**
 * 乗る区間。経路の解釈は `transit.ts` が行い、ここは型だけを受け取る（このファイルは他を読み込まない）。
 * 時刻はUnix秒。端末が現在時刻から「次の発車・降車・乗換」を選ぶ。
 */
export type LiveActivityTransit = {
  rides: {
    from: string;
    to: string;
    line?: string;
    platform?: string;
    dep: number;
    arr: number;
  }[];
};

export type LiveActivityRunning = {
  title: string;
  startedAt: string;
  /** 記録に紐づく移動（あれば、送信時に経路をContentStateへ載せる）。 */
  travelId?: string | null;
};

export function toContentState(
  running: LiveActivityRunning,
  transit?: LiveActivityTransit | null,
): LiveActivityContentState {
  return {
    title: running.title,
    startedAtEpoch: new Date(running.startedAt).getTime() / 1000,
    ...(transit ? { transit } : {}),
  };
}

/** 記録に起きた変化。呼び出し元が分かっていることだけを渡す。 */
export type LiveActivityChange =
  | { type: "started"; running: LiveActivityRunning; switched: boolean }
  | { type: "updated"; running: LiveActivityRunning }
  | { type: "stopped" };

export type LiveActivityPlan = "start" | "update" | "end";

/**
 * 記録中の状態を読み直して表示を合わせるときに送る変化（issue #1942）。
 *
 * `undefined`（読み取りに失敗して分からない）と `null`（記録していない）を分ける。分からない回に
 * `stopped` を送ると、記録中のまま表示が終わり、更新先のトークンまで消える。分からなければ何も送らない。
 */
export function liveActivityResyncChange(
  running: LiveActivityRunning | null | undefined,
): LiveActivityChange | null {
  if (running === undefined) return null;
  return running ? { type: "started", running, switched: true } : { type: "stopped" };
}

/**
 * どの種類を送るか。
 *
 * 切り替え（前の記録を止めて次を始めた）は、既存のアクティビティへ `update` を1通だけ送る。
 * end と start を別々に送るとAPNsは順序を保証しないため、表示が消えたり新旧が並んだりする。
 * 更新先（activity token）が1つも無いときは、更新できないので push-to-start に落とす。
 */
export function planLiveActivity(
  change: LiveActivityChange,
  hasActivityTokens: boolean,
): LiveActivityPlan {
  if (change.type === "stopped") return "end";
  if (change.type === "updated") return hasActivityTokens ? "update" : "start";
  if (change.switched && hasActivityTokens) return "update";
  return "start";
}

/**
 * 経路を読めなかった回の update を送らずに、今の表示を残すか（issue #1938）。
 *
 * ContentState は丸ごと置き換わるため、経路なしで送ると表示中の乗換案内が消える。対象は同じ記録の
 * 修正（`updated`）だけで、切り替えは前の記録の表示を残せないので送る。移動に紐づいていなければ
 * 経路なしが正しく、push-to-start（`start`）には消える表示が無い。
 * 送らなかった分は、アプリを開いたときの突き合わせで揃う。
 */
export function shouldHoldLiveActivityUpdate(
  change: LiveActivityChange,
  plan: LiveActivityPlan,
  transit: LiveActivityTransit | null | undefined,
): boolean {
  return (
    transit === undefined &&
    plan === "update" &&
    change.type === "updated" &&
    Boolean(change.running.travelId)
  );
}

/** `nowSeconds` より後で最初の発車・到着の時刻。無ければ null。 */
export function nextTransitBoundary(
  transit: LiveActivityTransit | null | undefined,
  nowSeconds: number,
): number | null {
  const later = (transit?.rides ?? [])
    .flatMap((ride) => [ride.dep, ride.arr])
    .filter((at) => at > nowSeconds);
  return later.length > 0 ? Math.min(...later) : null;
}

/**
 * `(since, until]` の間に発車・到着があったときの、更新の送信優先度（issue #1964）。無ければ null。
 *
 * 過ぎた発車をすぐ消す必要があるため発車は10、到着だけの回はOSの更新予算を使わない5にする。
 */
export function transitBoundaryPriority(
  transit: LiveActivityTransit,
  since: number,
  until: number,
): 10 | 5 | null {
  const crossed = (at: number) => at > since && at <= until;
  if (transit.rides.some((ride) => crossed(ride.dep))) return 10;
  return transit.rides.some((ride) => crossed(ride.arr)) ? 5 : null;
}

export function buildLiveActivityPayload(
  plan: LiveActivityPlan,
  running: LiveActivityRunning | null,
  nowSeconds: number,
  transit?: LiveActivityTransit | null,
): object {
  const state: LiveActivityContentState = running
    ? toContentState(running, transit)
    : { title: "", startedAtEpoch: nowSeconds };
  // 次の発車・到着を過ぎたら古い扱いにする。OSがそこで描き直すので、更新が届かないときの保険になる
  const boundary = nextTransitBoundary(state.transit, nowSeconds);
  const stale = boundary === null ? {} : { "stale-date": boundary };

  if (plan === "start") {
    return {
      aps: {
        timestamp: nowSeconds,
        event: "start",
        "content-state": state,
        ...stale,
        "attributes-type": LIVE_ACTIVITY_ATTRIBUTES_TYPE,
        attributes: {},
        // start では alert が要る（ロック画面に出す文面）
        alert: { title: "記録中", body: state.title },
      },
    };
  }

  if (plan === "update") {
    return { aps: { timestamp: nowSeconds, event: "update", "content-state": state, ...stale } };
  }

  // 終了。すぐに消す（dismissal-date が過去・現在ならロック画面から即座に外れる）
  return {
    aps: {
      timestamp: nowSeconds,
      event: "end",
      "content-state": state,
      "dismissal-date": nowSeconds,
    },
  };
}

export type LiveActivityTokenPlan = "keep" | "end" | "update";

/** 端末がトークン登録時に添える、表示中の内容。経路そのものは送らず、有無だけを受ける。 */
export type LiveActivityShown = { title: string; startedAtEpoch: number; hasTransit: boolean };

/**
 * アプリがactivity push tokenを登録してきたとき、そのアクティビティへすぐ送るものを決める（issue #1280）。
 *
 * 停止の end は「その時点で登録済みのトークン」にしか届かない。push-to-start で裏起動された端末は
 * トークンの登録が停止より遅れることがあり、そのままだと停止後も表示が残る。登録の時点で記録中で
 * なければ end を、別の記録を表示していれば update を送って合わせる。
 * `shown` は端末が表示している内容（古いアプリは添えないため null。そのときは記録中なら触らない）。
 *
 * アプリ自身が作ったアクティビティは乗換案内（`transit`）を持たないことがある（issue #1929）。
 * 記録が同じでも、経路の有無が表示と違えば update で合わせる（紐づけを外した後は経路を消す・issue #1933）。
 * `hasTransit` が undefined（サーバーが経路を読めなかった）なら、経路は触らない。
 */
export function planTokenRegistration(
  running: LiveActivityRunning | null,
  shown: LiveActivityShown | null,
  hasTransit: boolean | undefined,
): LiveActivityTokenPlan {
  if (!running) return "end";
  if (!shown) return "keep";
  const current = toContentState(running);
  // 停止ボタンの前提条件（`/api/shortcuts/activity/stop` の parseExpected）と同じく、秒の小数を
  // ミリ秒へ丸めて比べる（浮動小数の誤差だけを吸収し、別の記録は取り違えない）
  const sameStart =
    Math.round(current.startedAtEpoch * 1000) === Math.round(shown.startedAtEpoch * 1000);
  if (!sameStart || current.title !== shown.title) return "update";
  return hasTransit !== undefined && hasTransit !== shown.hasTransit ? "update" : "keep";
}
