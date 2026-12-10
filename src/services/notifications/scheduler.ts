import { isAnyPushConfigured } from "@/lib/push-configured";
import { isWorkApplyMailConfigured, runWorkApplyMail } from "@/services/notifications/work-apply-mail";
import { dispatchDueNotifications } from "@/services/notifications/dispatch";
import { listUsersToPlan, planUserNotifications } from "@/services/notifications/plan";

/**
 * 通知を送るためのタイマー（docs/spec.md §32）。
 *
 * iOSのホーム画面Webアプリには端末側で通知を予約する手段が無いため、時刻が来たことに
 * 気付けるのはサーバーだけになる。PM2はDaySpanを1プロセス（fork・instances: 1）で動かすので、
 * この中で数えていれば二重に送られることはない。
 *
 * 同じ処理は POST /api/internal/notifications/dispatch からも呼べる。手で確かめるときと、
 * 将来VPSのcronへ移すときの入口になる。
 */

/** 送信の間隔。時刻の指定が分単位なので、これ以上細かくしても意味が無い。 */
const TICK_MS = 60_000;

let started = false;

export function startNotificationScheduler(): void {
  if (started) return;
  started = true;

  // 鍵が無い環境（開発中の worktree など）では、送る相手も購読も作れない。
  // 毎分DBを引くだけの空回りになるため、そもそも始めない。
  if (!isAnyPushConfigured()) {
    console.info("[dayspan] notification scheduler: VAPID鍵・APNs認証キーのどちらも未設定のため起動しません。");
    return;
  }

  const timer = setInterval(() => {
    void runTick();
  }, TICK_MS);

  // このタイマーだけを理由にプロセスを生かし続けない。
  timer.unref();

  console.info("[dayspan] notification scheduler started.");
}

/**
 * 事前申請が未完了のときの会社宛てメールのタイマー（issue #1552）。
 *
 * Web Push の鍵が無い環境でも動くよう、通知のタイマーとは別に始める。本番以外で
 * 宛先（AIDE_TEXT_MAIL_URL）が未設定の環境（開発中の worktree など）では何もしない。手動dispatchの入口には載せない。
 */
let workApplyMailStarted = false;

export function startWorkApplyMailScheduler(): void {
  if (workApplyMailStarted) return;
  workApplyMailStarted = true;

  if (!isWorkApplyMailConfigured()) {
    console.info("[dayspan] work apply mail scheduler: 本番以外で AIDE_TEXT_MAIL_URL が未設定のため起動しません。");
    return;
  }

  const timer = setInterval(() => {
    void runWorkApplyMail().catch((error) => console.error("[dayspan] work apply mail failed:", error));
  }, TICK_MS);
  timer.unref();

  console.info("[dayspan] work apply mail scheduler started.");
}

/**
 * 下書きの作成が実行中かの印。
 *
 * 作成が60秒を超えると次のtickが重なり、手動の dispatch も同じ処理を呼ぶ。並行して走ると
 * Google・Notionへの取得が重なり、先に始めた古い内容が後から下書きを上書きする（issue #1948）。
 * タイマー（instrumentation）とAPIルートでモジュールが別々に読まれても共有できるよう globalThis に置く。
 */
const planningState = globalThis as typeof globalThis & { __dayspanNotificationPlanning?: boolean };

/**
 * 1回ぶんの処理。送信を先に行い、そのあとで下書きを作り直す。
 *
 * 重なったときに飛ばすのは下書きの作成だけ。送信は送る前の印で二重に送らないため（dispatch.ts）、
 * 長引く作成の間も時刻どおりに送り続ける。
 */
export async function runTick(now: Date = new Date()): Promise<void> {
  try {
    await dispatchDueNotifications(now);
  } catch (error) {
    console.error("[dayspan] notification dispatch failed:", error);
  }

  if (planningState.__dayspanNotificationPlanning) return;
  planningState.__dayspanNotificationPlanning = true;

  try {
    const userIds = await listUsersToPlan(now);
    for (const userId of userIds) {
      // ユーザーごとに catch し、1人の下書き作成が例外で落ちても残りのユーザーへ進む。
      // planUserNotifications() は最初に印を立てるため、ここで拾った例外がそのユーザーを
      // 毎分取り直させ続けることも無い。
      try {
        await planUserNotifications(userId, now);
      } catch (error) {
        console.error(`[dayspan] notification plan failed (userId=${userId}):`, error);
      }
    }
  } catch (error) {
    console.error("[dayspan] notification plan failed:", error);
  } finally {
    planningState.__dayspanNotificationPlanning = false;
  }
}
