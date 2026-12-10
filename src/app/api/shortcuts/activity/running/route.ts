import { resolveActivityStopUserId, shortcutJson } from "@/app/api/shortcuts/shared";
import { getRunningActivity } from "@/services/activity/running";
import { loadLiveActivityTransit } from "@/services/live-activity/notify";

/**
 * 記録中の項目を返す（issue #971）。アプリが起動時・前面に戻ったときに、手元のライブアクティビティと
 * 突き合わせるために読む。DBの1行を読むだけで、Google・Notionへの往復は無い
 * （`/api/widget/activity` は今日の合計のためにGoogleを読むため、起動のたびには重い）。
 * 乗換案内の経路があれば `transit` も返し、アプリが作る・直す表示にも載せる（issue #1929）。
 * `transitKnown` は経路を読めたかで、true かつ `transit` が null なら、アプリは表示中の経路を消す（issue #1933）。
 */
export async function GET(request: Request) {
  const auth = await resolveActivityStopUserId(request);
  if (!auth.ok) return auth.response;

  const running = await getRunningActivity(auth.userId);
  const transit = running ? await loadLiveActivityTransit(auth.userId, running.travelId) : null;
  return shortcutJson({
    ok: true,
    running: running
      ? {
          title: running.title,
          startedAt: running.startedAt,
          transit: transit ?? null,
          transitKnown: transit !== undefined,
        }
      : null,
    message: running ? `${running.title}を記録中です。` : "記録していません。",
  });
}
