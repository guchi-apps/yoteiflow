import { NextResponse } from "next/server";

import { requireUserId } from "@/lib/auth-user";
import { db } from "@/lib/db";
import { parseCommuteTitle } from "@/lib/work-sync/freeze";
import { getTravel } from "@/services/travel/plans";

/**
 * 勤務記録から自動生成した移動かを返す（issue #1701）。
 * 移動の出発地・目的地は `名前 住所` で保存されており、よく使う電車（`WorkTrain`）・既定の移動時間
 * （`WorkRouteDefault`）のキー（生の場所名）とは一致しない。キーは `WorkGenerated` の控えの見出し
 * （`<出発> → <到着>`、勤務同期が生の名前で組み立てる）から求める。DaySpanのDBだけを読み、外部APIは呼ばない。
 * 登録済みかを画面が判定できるよう、その組の電車と既定の移動時間も返す（issue #1809）。
 */
export async function GET(_request: Request, { params }: { params: Promise<{ travelId: string }> }) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { travelId } = await params;
  if (!(await getTravel(userId, travelId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const row = await db.workGenerated.findFirst({
    where: { userId, travelPlanId: travelId, kind: { in: ["OUTBOUND", "RETURN"] } },
    select: { kind: true, snapshot: true },
  });
  const pair = parseCommuteTitle((row?.snapshot as { title?: unknown } | null)?.title);
  if (!row || !pair) return NextResponse.json({ commute: null });

  const [trains, routes] = await Promise.all([
    db.workTrain.findMany({
      where: { userId, ...pair },
      select: { departMinutes: true, durationMinutes: true },
    }),
    db.workRouteDefault.findMany({ where: { userId, ...pair }, select: { mode: true, minutes: true } }),
  ]);
  return NextResponse.json({ commute: { kind: row.kind, ...pair }, registered: { trains, routes } });
}
