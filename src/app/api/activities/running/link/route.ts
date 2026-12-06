import { after, NextResponse } from "next/server";

import { activityConflictResponse } from "@/app/api/activities/shared";
import { requireUserId } from "@/lib/auth-user";
import { getRunningActivity } from "@/services/activity/running";
import { notifyLiveActivity } from "@/services/live-activity/notify";
import { getRunningLink, RunningLinkError, setRunningLink } from "@/services/activity/running-link";
import type { RunningLinkTarget } from "@/types/activity";

/** 記録中の1件の紐づけ先（issue #1839）。DaySpanのDBだけを読み書きする。 */
export async function GET() {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  return NextResponse.json({ link: await getRunningLink(userId) });
}

/** 紐づける（`target` が null なら外す）。 */
export async function PUT(request: Request) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    expectedStartedAt?: string;
    target?: RunningLinkTarget | null;
  } | null;
  const expected = new Date(body?.expectedStartedAt ?? "");
  const target = body?.target;
  const validTarget =
    target === null ||
    (target?.kind === "travel" && typeof target.travelId === "string") ||
    (target?.kind === "event" &&
      typeof target.calendarId === "string" &&
      typeof target.eventId === "string" &&
      typeof target.title === "string");
  if (Number.isNaN(expected.getTime()) || target === undefined || !validTarget) {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }

  try {
    if (!(await setRunningLink(userId, expected, target))) {
      return NextResponse.json(
        { error: "not_running", message: "記録中の活動がありません。" },
        { status: 404 },
      );
    }
    // 移動の紐づけが変わると経路の表示も変わる（issue #1923）。ベストエフォートで送る
    after(async () => {
      const running = await getRunningActivity(userId);
      if (running) await notifyLiveActivity(userId, { type: "updated", running });
    });
    return NextResponse.json({ link: await getRunningLink(userId) });
  } catch (error) {
    if (error instanceof RunningLinkError) {
      return NextResponse.json({ error: error.code, message: error.message }, { status: 400 });
    }
    const conflict = activityConflictResponse(error);
    if (conflict) return conflict;
    throw error;
  }
}
