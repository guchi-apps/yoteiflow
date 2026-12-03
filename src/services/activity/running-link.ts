import { db } from "@/lib/db";
import { travelTitle } from "@/lib/travel-title";
import { ActivityRecordChangedError } from "@/services/activity/running";
import { listActivityCalendarIds } from "@/services/activity/settings";
import type { RunningLink, RunningLinkTarget } from "@/types/activity";

/**
 * 記録中の1件の紐づけ先（issue #1839・docs/spec.md §27）。
 *
 * 記録はまだGoogleに無いため、相手は `RunningActivity` に覚えておき、停止した時点で
 * `stopRunningActivity()` が `ActivityEventLink` にする。予定と移動はどちらか1つ。
 */
export class RunningLinkError extends Error {
  readonly code: "invalid_input" | "planned_is_activity" | "travel_not_found";

  constructor(code: RunningLinkError["code"], message: string) {
    super(message);
    this.code = code;
    this.name = "RunningLinkError";
  }
}

/** 記録中の紐づけ先。記録していない・紐づけていないときは null。 */
export async function getRunningLink(userId: string): Promise<RunningLink | null> {
  const running = await db.runningActivity.findUnique({ where: { userId } });
  if (!running) return null;

  if (running.travelId) {
    const travel = await db.travelPlan.findFirst({ where: { id: running.travelId, userId } });
    if (!travel) return null;
    return {
      kind: "travel",
      travelId: travel.id,
      title: travelTitle(travel),
      start: travel.departAt.toISOString(),
      end: travel.arriveAt.toISOString(),
    };
  }

  if (!running.plannedEventId) return null;
  return {
    kind: "event",
    calendarId: running.plannedCalendarId ?? "",
    eventId: running.plannedEventId,
    title: running.plannedTitle ?? "",
  };
}

/**
 * 紐づけ先を決める。`target` が null なら外す。
 *
 * 操作した画面が見ていた記録（開始時刻）といまの記録が違えば、別の記録へは付けない。
 * 記録していなければ false。
 */
export async function setRunningLink(
  userId: string,
  expectedStartedAt: Date,
  target: RunningLinkTarget | null,
): Promise<boolean> {
  const running = await db.runningActivity.findUnique({ where: { userId } });
  if (!running) return false;
  if (running.startedAt.getTime() !== expectedStartedAt.getTime()) {
    throw new ActivityRecordChangedError();
  }

  const data = {
    travelId: null as string | null,
    plannedCalendarId: null as string | null,
    plannedEventId: null as string | null,
    plannedTitle: null as string | null,
  };

  if (target?.kind === "travel") {
    const travel = await db.travelPlan.findFirst({ where: { id: target.travelId, userId } });
    if (!travel) throw new RunningLinkError("travel_not_found", "移動が見つかりません。");
    data.travelId = travel.id;
  } else if (target?.kind === "event") {
    if (!target.calendarId || !target.eventId) {
      throw new RunningLinkError("invalid_input", "紐づけの指定が正しくありません。");
    }
    const activityCalendarIds = await listActivityCalendarIds(userId);
    if (activityCalendarIds.includes(target.calendarId)) {
      throw new RunningLinkError("planned_is_activity", "活動記録どうしは紐づけられません。");
    }
    data.plannedCalendarId = target.calendarId;
    data.plannedEventId = target.eventId;
    data.plannedTitle = target.title.slice(0, 191);
  }

  const result = await db.runningActivity.updateMany({
    where: { userId, id: running.id },
    data,
  });
  return result.count > 0;
}
