import { after } from "next/server";

import { activityConflictResponse } from "@/app/api/activities/shared";
import {
  json,
  readJson,
  requireExpected,
  resolveActivityContext,
} from "@/app/api/internal/activities/shared";
import { requireInternalEventsApiKey } from "@/lib/internal-auth";
import { updateRunningActivityStart } from "@/services/activity/running";
import { parseLocalDateTime, toInternalRunning } from "@/services/internal/activities";
import { notifyLiveActivity } from "@/services/live-activity/notify";

type Body = { startedAt?: unknown; expectedStartedAt?: unknown; expectedTitle?: unknown };

/** サーバー間（AIDE）から記録中の開始時刻を直す（issue #1792）。 */
export async function PATCH(request: Request) {
  const unauthorized = await requireInternalEventsApiKey(request);
  if (unauthorized) return unauthorized;

  const body = await readJson<Body>(request);
  if (!body) return json({ error: "invalid_json_body" }, 400);
  const expected = requireExpected(body);
  if (!expected) return json({ error: "expectedStartedAt and expectedTitle are required" }, 400);

  const context = await resolveActivityContext(request);
  if (context instanceof Response) return context;
  const { userId, timeZone } = context;

  const startedAt = parseLocalDateTime(body.startedAt, timeZone);
  if (!startedAt) return json({ error: "startedAt must be in YYYY-MM-DDTHH:mm format" }, 400);

  try {
    const running = await updateRunningActivityStart(userId, startedAt, expected);
    if (!running) {
      return json({ error: "not_running", message: "記録中の項目はありません。" }, 404);
    }

    after(() => notifyLiveActivity(userId, { type: "updated", running }));

    return json({ running: toInternalRunning(running, timeZone) });
  } catch (error) {
    const conflict = activityConflictResponse(error);
    if (conflict) return conflict;
    throw error;
  }
}
