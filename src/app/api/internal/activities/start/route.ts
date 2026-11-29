import { after } from "next/server";

import { activityConflictResponse } from "@/app/api/activities/shared";
import { json, readJson, resolveActivityContext } from "@/app/api/internal/activities/shared";
import { externalApiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { requireInternalEventsApiKey } from "@/lib/internal-auth";
import { ACTIVITY_NAME_MAX_LENGTH } from "@/services/activity/presets";
import {
  ActivityCalendarNotFoundError,
  getRunningActivity,
  startActivity,
} from "@/services/activity/running";
import { parseLocalDateTime, toInternalRunning } from "@/services/internal/activities";
import { notifyLiveActivity } from "@/services/live-activity/notify";

type Body = { presetId?: unknown; title?: unknown; startedAt?: unknown };

/**
 * サーバー間（AIDE）から記録を始める（issue #1792）。別の項目を記録中なら、画面と同じく
 * そこまでを予定にして切り替える。
 *
 * 同じ項目を記録中なら何もしない（`already_running`）。会話の道具は応答を取り逃して同じ要求を
 * 送り直すことがあり、そのたびに締めて始め直すと記録が細切れになる。
 */
export async function POST(request: Request) {
  const unauthorized = await requireInternalEventsApiKey(request);
  if (unauthorized) return unauthorized;

  const body = await readJson<Body>(request);
  if (!body) return json({ error: "invalid_json_body" }, 400);

  const context = await resolveActivityContext(request);
  if (context instanceof Response) return context;
  const { userId, timeZone } = context;

  let title = typeof body.title === "string" ? body.title.trim() : "";
  if (typeof body.presetId === "string" && body.presetId) {
    const preset = await db.activityPreset.findFirst({ where: { id: body.presetId, userId } });
    if (!preset) return json({ error: "preset_not_found" }, 404);
    title = preset.name;
  }
  if (!title) return json({ error: "presetId or title is required" }, 400);
  if (title.length > ACTIVITY_NAME_MAX_LENGTH) {
    return json(
      { error: "title_too_long", message: `${ACTIVITY_NAME_MAX_LENGTH}文字以内で入力してください。` },
      400,
    );
  }

  let startedAt: Date | undefined;
  if (body.startedAt !== undefined && body.startedAt !== null) {
    const parsed = parseLocalDateTime(body.startedAt, timeZone);
    if (!parsed) return json({ error: "startedAt must be in YYYY-MM-DDTHH:mm format" }, 400);
    startedAt = parsed;
  }

  try {
    const current = await getRunningActivity(userId);
    if (current?.title === title) {
      return json({
        status: "already_running",
        running: toInternalRunning(current, timeZone),
        saved: null,
      });
    }

    const result = await startActivity(userId, { title, startedAt });

    after(() =>
      notifyLiveActivity(userId, {
        type: "started",
        running: result.running,
        switched: result.saved !== null,
      }),
    );

    return json({
      status: "started",
      running: toInternalRunning(result.running, timeZone),
      saved: result.saved,
    });
  } catch (error) {
    const conflict = activityConflictResponse(error);
    if (conflict) return conflict;
    if (error instanceof ActivityCalendarNotFoundError) {
      return json({ error: "calendar_not_found", message: error.message }, 404);
    }
    return externalApiError("google", "活動記録の開始", error);
  }
}
