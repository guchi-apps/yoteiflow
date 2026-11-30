import { NextResponse } from "next/server";

import { requireUserId } from "@/lib/auth-user";
import { listActivityPresets } from "@/services/activity/presets";
import { getRunningActivity } from "@/services/activity/running";
import { listActivityLinksForTravel } from "@/services/calendar/activity-event-links";

/**
 * 移動の表示画面の「活動記録」カードが読む一式（issue #1810・docs/spec.md §29）。
 * 項目・記録中の1件・この移動に紐づいた記録を1回の往復で返す。DaySpanのDBだけを読む。
 */
export async function GET(_request: Request, { params }: { params: Promise<{ travelId: string }> }) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { travelId } = await params;
  const [presets, running, records] = await Promise.all([
    listActivityPresets(userId),
    getRunningActivity(userId),
    listActivityLinksForTravel(userId, travelId),
  ]);

  return NextResponse.json({ presets, running, records });
}
