import { resolveWidgetUserId, widgetJson } from "@/app/api/widget/shared";
import { isWidgetFreshRequest } from "@/lib/widget-fresh";
import { buildWidgetNext } from "@/services/widget/next";

/**
 * iPhoneウィジェットの「次の予定」（予定・タスク・明日のゴミ出しと勤務先・docs/spec.md §28）。
 * 読み取り専用。面ごとにパスを分けているのは他の面と同じ理由（docs/spec.md §20）。
 */
export async function GET(request: Request) {
  const auth = await resolveWidgetUserId(request);
  if (!auth.ok) return auth.response;

  return widgetJson(await buildWidgetNext(auth.userId, { fresh: isWidgetFreshRequest(request.headers) }));
}
