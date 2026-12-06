import { NextResponse } from "next/server";

import { resolveWidgetUserId, widgetJson } from "@/app/api/widget/shared";
import { isWidgetFreshRequest } from "@/lib/widget-fresh";
import { buildWidgetSchedule } from "@/services/widget/schedule";

/**
 * iPhoneウィジェットが読む今日の予定（docs/spec.md §28）。
 *
 * ウィジェットを編集の `Parameter` に `schedule` を入れた枠がここを読む。面ごとにパスを
 * 分けているのは、1つにまとめると買い物リストを見るためだけの更新でもGoogle Calendarへ
 * 問い合わせることになるため（docs/spec.md §20）。
 */
export async function GET(request: Request) {
  const auth = await resolveWidgetUserId(request);
  if (!auth.ok) return auth.response;

  // 任意の `date`（YYYY-MM-DD・今日の前後7日）。Apple Watchのアプリが日ごとに読む（issue #1881）
  const dateParam = new URL(request.url).searchParams.get("date");
  const result = await buildWidgetSchedule(auth.userId, {
    fresh: isWidgetFreshRequest(request.headers),
    dateParam,
  });
  if ("error" in result) {
    return NextResponse.json(
      { error: "invalid_date", message: "dateは今日の前後7日以内のYYYY-MM-DDで指定してください。" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  return widgetJson(result);
}
