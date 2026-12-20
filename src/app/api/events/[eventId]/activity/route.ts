import { NextResponse } from "next/server";

import { requireUserId } from "@/lib/auth-user";
import { listActivityPresets } from "@/services/activity/presets";
import { getRunningActivity } from "@/services/activity/running";
import { listActivityLinksForEvent } from "@/services/calendar/activity-event-links";

/**
 * 予定の表示画面の「活動記録」カードが読む一式（issue #2029・docs/spec.md §27）。
 * 項目・記録中の1件・この予定に紐づいた記録を1回の往復で返す。DaySpanのDBだけを読む。
 */
export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { eventId } = await params;
  const [presets, running, records] = await Promise.all([
    listActivityPresets(userId),
    getRunningActivity(userId),
    listActivityLinksForEvent(userId, eventId),
  ]);

  return NextResponse.json({ presets, running, records });
}
