import { isApnsConfigured } from "@/lib/apns/config";
import {
  isApnsEnvironment,
  sendLiveActivity,
  type ApnsEnvironment,
  type ApnsResult,
} from "@/lib/apns/send";
import {
  buildLiveActivityPayload,
  type LiveActivityTransit,
  planLiveActivity,
  planTokenRegistration,
  shouldHoldLiveActivityUpdate,
  transitBoundaryPriority,
  type LiveActivityChange,
  type LiveActivityShown,
} from "@/lib/live-activity/payload";
import { buildLiveActivityTransit, joinLiveActivityTransit } from "@/lib/live-activity/transit";
import { db } from "@/lib/db";
import { getRunningActivity } from "@/services/activity/running";

/**
 * 記録に紐づく移動の経路を、ライブアクティビティへ載せる形にする（issue #1923）。
 * 再検索の続きとして登録した移動があれば、その経路も続けて載せる（issue #1999）。
 *
 * start・update・トークン登録時の同期・アプリの突き合わせ（`/api/shortcuts/activity/running`）の全てがここを通す。呼び出し元ごとに組み立てると、
 * 開始時刻の修正などの update で経路が落ちて表示が消えるため。移動の本体はDaySpanのDBにあり、
 * 外部APIの往復は増えない。移動が無い・経路として読めないときは null（経路なしが確定・従来の表示）、
 * DBの読み取りに失敗したときは undefined（分からない）。分けるのは、端末が表示中の乗換案内を
 * 消してよいのが前者だけのため（issue #1933）。
 *
 * 移動IDは、項目名・開始時刻と一緒に読んだ記録中の1件から渡す。ここで記録中の行を読み直すと、
 * その間の切り替えで新しい項目名に前の移動の経路が組み合わさる（issue #1968）。
 */
export async function loadLiveActivityTransit(
  userId: string,
  travelId: string | null | undefined,
): Promise<LiveActivityTransit | null | undefined> {
  if (!travelId) return null;
  try {
    const [chain, setting] = await Promise.all([
      loadTravelChain(userId, travelId),
      db.uiSetting.findUnique({ where: { userId }, select: { timeZone: true } }),
    ]);
    const timeZone = setting?.timeZone ?? "Asia/Tokyo";
    return joinLiveActivityTransit(
      chain.map((travel) => ({
        // 旧データは経路の全文がメモに入っている（`routeDetail` が無いとき）
        transit: buildLiveActivityTransit(travel.routeDetail ?? travel.note, travel.departAt, timeZone),
        arriveAt: travel.arriveAt,
      })),
      Math.floor(Date.now() / 1000),
    );
  } catch (error) {
    console.error("[dayspan] live activity transit failed:", error);
    return undefined;
  }
}

/** 再検索の続きをたどる上限。 */
const MAX_TRAVEL_CHAIN = 4;

/**
 * 記録中の移動と、その続きの移動を順に返す（移動が無ければ空）。同じ移動から2回続きを登録したときは、
 * 後に作った方をたどる。
 */
async function loadTravelChain(userId: string, travelId: string) {
  const select = { id: true, routeDetail: true, note: true, departAt: true, arriveAt: true } as const;
  let travel = await db.travelPlan.findFirst({ where: { id: travelId, userId }, select });
  const chain: NonNullable<typeof travel>[] = [];
  while (travel && !chain.some((item) => item.id === travel!.id)) {
    chain.push(travel);
    if (chain.length >= MAX_TRAVEL_CHAIN) break;
    travel = await db.travelPlan.findFirst({
      where: { userId, previousTravelId: travel.id },
      orderBy: { createdAt: "desc" },
      select,
    });
  }
  return chain;
}

/**
 * 記録の開始・切り替え・停止・開始時刻の修正を、iOSアプリのライブアクティビティへ伝える（issue #971）。
 *
 * 呼び出し元（記録を変える全ての経路）から同じこの1関数を呼ぶ。サービス（running.ts）の中に
 * 置かないのは、`startActivity()` が内部で停止を呼ぶため、そこへ置くと切り替えで end と start が
 * 別々に飛ぶため。ベストエフォートで、失敗しても記録そのものは成功のまま（例外を投げない）。
 */
export async function notifyLiveActivity(
  userId: string,
  change: LiveActivityChange,
): Promise<void> {
  try {
    if (!isApnsConfigured()) return;

    const tokenRows = await db.liveActivityToken.findMany({ where: { userId } });
    const plan = planLiveActivity(change, tokenRows.length > 0);
    const running = change.type === "stopped" ? null : change.running;
    const transit =
      running && plan !== "end" ? await loadLiveActivityTransit(userId, running.travelId) : null;
    if (shouldHoldLiveActivityUpdate(change, plan, transit)) return;
    const payload = buildLiveActivityPayload(
      plan,
      running,
      Math.floor(Date.now() / 1000),
      transit,
    );

    const targets =
      plan === "start"
        ? await db.liveActivityDevice.findMany({ where: { userId } })
        : tokenRows;

    await Promise.all(
      targets
        .filter((target) => isApnsEnvironment(target.environment))
        .map(async (target) => {
          const result: ApnsResult = await sendLiveActivity(
            { token: target.token, environment: target.environment as "sandbox" | "production" },
            payload,
          );
          if (result.status === "gone") {
            // 失効（終了済みのアクティビティなど）は消す。次の記録ではpush-to-startで始まる。
            await (plan === "start"
              ? db.liveActivityDevice.deleteMany({ where: { id: target.id } })
              : db.liveActivityToken.deleteMany({ where: { id: target.id } })
            ).catch(() => null);
          } else if (result.status === "failed") {
            console.error("[dayspan] live activity push failed:", result.reason);
          }
        }),
    );

    // 終わったアクティビティのトークンはもう使えない。残すと次の記録でupdateの宛先になり得る。
    // 消すのは end を送ったものだけにする。送っている間に登録されたトークンまで消すと、その端末へは
    // end が届かないまま宛先が無くなる（登録側は記録中でないことを見て自分で end を送る・issue #1280）。
    if (change.type === "stopped" && tokenRows.length > 0) {
      await db.liveActivityToken
        .deleteMany({ where: { id: { in: tokenRows.map((row) => row.id) } } })
        .catch(() => null);
    }
  } catch (error) {
    console.error("[dayspan] live activity notify failed:", error);
  }
}

/** 表示中のアクティビティ（登録済みの activity push token）へ `update` を送る。 */
async function sendLiveActivityUpdate(
  tokenRows: { id: string; token: string; environment: string }[],
  payload: object,
  priority?: 10 | 5,
): Promise<void> {
  await Promise.all(
    tokenRows
      .filter((row) => isApnsEnvironment(row.environment))
      .map(async (row) => {
        const result = await sendLiveActivity(
          { token: row.token, environment: row.environment as ApnsEnvironment },
          payload,
          priority === undefined ? undefined : { priority },
        );
        if (result.status === "gone") {
          await db.liveActivityToken.deleteMany({ where: { id: row.id } }).catch(() => null);
        } else if (result.status === "failed") {
          console.error("[dayspan] live activity push failed:", result.reason);
        }
      }),
  );
}

/**
 * 移動を書き換えた・消した・続きを登録したあと、記録中の移動に関係すれば乗換案内を送り直す（issue #1999）。
 *
 * `changedTravelIds` は変わった移動と、続きだったときはその前の移動。更新先があるものだけを相手にする
 * （`refreshLiveActivityTransit` と同じ理由で、push-to-start には倒さない）。経路を読めなかった回は
 * 表示中の内容を残す。ベストエフォート（例外を投げない）。
 */
export async function refreshLiveActivityForTravel(
  userId: string,
  changedTravelIds: (string | null)[],
): Promise<void> {
  try {
    if (!isApnsConfigured()) return;
    const tokenRows = await db.liveActivityToken.findMany({ where: { userId } });
    if (tokenRows.length === 0) return;
    const running = await getRunningActivity(userId);
    if (!running?.travelId) return;
    if (!changedTravelIds.includes(running.travelId)) {
      const chain = await loadTravelChain(userId, running.travelId);
      if (!chain.some((travel) => changedTravelIds.includes(travel.id))) return;
    }
    const transit = await loadLiveActivityTransit(userId, running.travelId);
    if (transit === undefined) return;
    await sendLiveActivityUpdate(
      tokenRows,
      buildLiveActivityPayload("update", running, Math.floor(Date.now() / 1000), transit),
    );
  } catch (error) {
    console.error("[dayspan] live activity travel refresh failed:", error);
  }
}

/**
 * `(since, until]` に発車・到着があれば、表示中のアクティビティを描き直させる（issue #1964）。
 *
 * ライブアクティビティは端末の時刻指定では描き直されないため、サーバーから `update` を送る。
 * 更新先（activity token）があるものだけを相手にする。`notifyLiveActivity()` は更新先が無いと
 * push-to-start に倒すので使わない（停止と重なると、終わった記録の表示が作られる）。
 */
export async function refreshLiveActivityTransit(
  userId: string,
  since: number,
  until: number,
): Promise<void> {
  try {
    const tokenRows = await db.liveActivityToken.findMany({ where: { userId } });
    if (tokenRows.length === 0) return;
    const running = await getRunningActivity(userId);
    if (!running) return;
    const transit = await loadLiveActivityTransit(userId, running.travelId);
    if (!transit) return;
    const priority = transitBoundaryPriority(transit, since, until);
    if (priority === null) return;

    await sendLiveActivityUpdate(
      tokenRows,
      buildLiveActivityPayload("update", running, until, transit),
      priority,
    );
  } catch (error) {
    console.error("[dayspan] live activity transit refresh failed:", error);
  }
}

/**
 * 登録されたばかりのactivity push tokenのアクティビティを、今の記録に合わせる（issue #1280）。
 *
 * push-to-start で裏起動された端末は、トークンの登録が停止より遅れることがある。停止の end は
 * その時点で登録済みのトークンにしか送られないため、登録の時点で記録中でなければここで end を送り、
 * トークンは残さない。別の記録を表示している・経路の有無が表示と違うときは update で合わせる。
 * ベストエフォート（例外を投げない）。
 */
export async function syncRegisteredLiveActivityToken(
  userId: string,
  target: { token: string; environment: ApnsEnvironment },
  shown: LiveActivityShown | null,
): Promise<void> {
  try {
    if (!isApnsConfigured()) return;

    const running = await getRunningActivity(userId);
    const transit = running ? await loadLiveActivityTransit(userId, running.travelId) : null;
    const plan = planTokenRegistration(
      running,
      shown,
      transit === undefined ? undefined : transit !== null,
    );
    if (plan === "keep") return;

    const payload = buildLiveActivityPayload(plan, running, Math.floor(Date.now() / 1000), transit);
    const result = await sendLiveActivity(target, payload);
    if (result.status === "failed") {
      console.error("[dayspan] live activity push failed:", result.reason);
    }
    if (plan === "end" || result.status === "gone") {
      await db.liveActivityToken
        .deleteMany({ where: { token: target.token.toLowerCase() } })
        .catch(() => null);
    }
  } catch (error) {
    console.error("[dayspan] live activity token sync failed:", error);
  }
}
