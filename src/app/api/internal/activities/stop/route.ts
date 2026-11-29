import { after } from "next/server";

import { activityConflictResponse } from "@/app/api/activities/shared";
import {
  json,
  readJson,
  requireExpected,
  resolveActivityContext,
} from "@/app/api/internal/activities/shared";
import { externalApiError } from "@/lib/api-error";
import { requireInternalEventsApiKey } from "@/lib/internal-auth";
import { ActivityCalendarNotFoundError, stopRunningActivity } from "@/services/activity/running";
import { parseLocalDateTime } from "@/services/internal/activities";
import { notifyLiveActivity } from "@/services/live-activity/notify";

type Body = { endedAt?: unknown; expectedStartedAt?: unknown; expectedTitle?: unknown };

/** サーバー間（AIDE）から記録を止め、予定にする（issue #1792）。 */
export async function POST(request: Request) {
  const unauthorized = await requireInternalEventsApiKey(request);
  if (unauthorized) return unauthorized;

  const body = await readJson<Body>(request);
  if (!body) return json({ error: "invalid_json_body" }, 400);
  const expected = requireExpected(body);
  if (!expected) return json({ error: "expectedStartedAt and expectedTitle are required" }, 400);

  const context = await resolveActivityContext(request);
  if (context instanceof Response) return context;
  const { userId, timeZone } = context;

  let endedAt = new Date();
  if (body.endedAt !== undefined && body.endedAt !== null) {
    const parsed = parseLocalDateTime(body.endedAt, timeZone);
    if (!parsed) return json({ error: "endedAt must be in YYYY-MM-DDTHH:mm format" }, 400);
    endedAt = parsed;
  }

  try {
    const result = await stopRunningActivity(userId, endedAt, { expected });

    // 止まっていた場合も、取り残されたライブアクティビティを片付けるために送る（#971）。
    after(() => notifyLiveActivity(userId, { type: "stopped" }));

    if (result.status === "not_running") {
      return json({ error: "not_running", message: "記録中の項目はありません。" }, 404);
    }

    return json({ saved: result.range });
  } catch (error) {
    const conflict = activityConflictResponse(error);
    if (conflict) return conflict;
    if (error instanceof ActivityCalendarNotFoundError) {
      return json({ error: "calendar_not_found", message: error.message }, 404);
    }
    return externalApiError("google", "活動記録の保存", error);
  }
}
