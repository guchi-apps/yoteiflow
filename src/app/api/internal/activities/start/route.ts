import { after } from "next/server";

import { activityConflictResponse } from "@/app/api/activities/shared";
import { json, readJson, resolveActivityContext } from "@/app/api/internal/activities/shared";
import { externalApiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { requireInternalEventsApiKey } from "@/lib/internal-auth";
import { liveActivityResyncChange } from "@/lib/live-activity/payload";
import { ACTIVITY_NAME_MAX_LENGTH, recordActivityUse } from "@/services/activity/presets";
import {
  ActivityCalendarNotFoundError,
  getRunningActivity,
  insertRunningActivity,
  resolveActivityCalendarId,
  resolveRecordTime,
  stopRunningActivity,
  ActivityRecordChangedError,
} from "@/services/activity/running";
import { parseLocalDateTime, toInternalRunning } from "@/services/internal/activities";
import {
  insertRunningWith,
  liveActivityChangeFor,
  parseStartExpected,
  runInternalStart,
  stopExpectedWith,
  type ActivityStartDeps,
} from "@/services/internal/activity-start";
import { assertIdempotencyKey } from "@/services/internal/task-operations";
import { operationStore, requestHash } from "@/services/internal/tasks";
import { notifyLiveActivity } from "@/services/live-activity/notify";

type Body = {
  presetId?: unknown;
  title?: unknown;
  startedAt?: unknown;
  expectedTitle?: unknown;
  expectedStartedAt?: unknown;
};

const deps: ActivityStartDeps = {
  store: operationStore,
  now: () => new Date(),
  getRunning: getRunningActivity,
  resolveStartedAt: (at, now) => (at ? resolveRecordTime(at, now, "開始") : now),
  async resolveCalendarId(userId) {
    const calendarId = await resolveActivityCalendarId(userId);
    if (!calendarId) throw new ActivityCalendarNotFoundError();
    return calendarId;
  },
  stopExpected: stopExpectedWith(
    (userId, endedAt, expected) =>
      stopRunningActivity(userId, endedAt, {
        expected,
        earlierThanStartMessage:
          "開始時刻が、記録中の項目の開始より前です。記録中のものを先に停止するか、それより後の時刻を指定してください。",
      }),
    (error) => error instanceof ActivityRecordChangedError,
  ),
  insertRunning: insertRunningWith(insertRunningActivity),
};

/** 記録中の状態を読み直して、ライブアクティビティを合わせる。 */
async function syncLiveActivity(userId: string): Promise<void> {
  const change = liveActivityResyncChange(
    await getRunningActivity(userId).catch(() => undefined),
  );
  if (change) await notifyLiveActivity(userId, change);
}

/**
 * サーバー間（AIDE）から記録を始める（issue #1792）。別の項目を記録中なら、画面と同じく
 * そこまでを予定にして切り替える。同じ項目を記録中なら何もしない（`already_running`）。
 *
 * 応答を取り逃した要求の再送が、あとから始めた別の記録を終わらせないように、`Idempotency-Key` と
 * 確かめた時点の記録中の状態（`expectedTitle`・`expectedStartedAt`。何も無ければ両方 null）を
 * 必須にする（issue #1799）。
 */
export async function POST(request: Request) {
  const unauthorized = await requireInternalEventsApiKey(request);
  if (unauthorized) return unauthorized;

  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  try {
    assertIdempotencyKey(idempotencyKey);
  } catch {
    return json({ error: "invalid_idempotency_key", message: "Idempotency-Key が必要です。" }, 400);
  }

  const body = await readJson<Body>(request);
  if (!body) return json({ error: "invalid_json_body" }, 400);

  const expected = parseStartExpected(body);
  if (expected === "invalid") {
    return json(
      { error: "expectedStartedAt and expectedTitle are required (both null when nothing is running)" },
      400,
    );
  }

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
    const outcome = await runInternalStart(
      deps,
      {
        userId,
        idempotencyKey,
        // 送られた値そのものを照合する（項目の改名で同じ再送が別の要求にならないように）。
        requestHash: requestHash([
          body.presetId ?? null,
          body.title ?? null,
          body.startedAt ?? null,
          body.expectedTitle,
          body.expectedStartedAt,
        ]),
      },
      { title, startedAt },
      expected,
    );
    const change = liveActivityChangeFor(outcome);
    if (change === "sync") after(() => syncLiveActivity(userId));

    if (outcome.kind === "in_progress") {
      return json(
        { error: "operation_in_progress", retryAfterSeconds: outcome.retryAfterSeconds },
        409,
      );
    }

    if (outcome.kind === "reconciliation_required") {
      if (outcome.cause !== undefined) {
        console.error("[dayspan] internal activity start failed after stopping the previous record:", outcome.cause);
      }
      return json(
        {
          error: "result_unknown",
          executed: "unknown",
          retryWithSameKey: false,
          reconciliationRequired: true,
          // 前の記録を締めて予定にできていた時間帯。分からなければ null
          saved: outcome.saved,
          message: outcome.saved
            ? "前の記録は予定にしましたが、新しい記録を始められたか分かりません。実行し直していません。記録中の状態を確かめてください。"
            : "前の要求が途中で止まり、開始できたか分かりません。実行し直していません。記録中の状態を確かめてください。",
        },
        502,
      );
    }

    const { result, replayed } = outcome;
    const running = result.running ? toInternalRunning(result.running, timeZone) : null;
    if (result.status === "record_changed") {
      return json(
        {
          error: "record_changed",
          message: "記録中の項目が指定と違うため、開始していません。",
          running,
          saved: result.saved,
          replayed,
        },
        409,
      );
    }

    if (result.status === "started" && !replayed) await recordActivityUse(userId, title);

    if (change === "started" && result.status === "started") {
      const started = result.running;
      after(() =>
        notifyLiveActivity(userId, {
          type: "started",
          running: started,
          switched: result.saved !== null,
        }),
      );
    }

    return json({ status: result.status, running, saved: result.saved, replayed });
  } catch (error) {
    if (error instanceof Error && error.message === "idempotency_key_reused") {
      return json({ error: "idempotency_key_reused", message: "同じキーで内容が違う要求です。" }, 409);
    }
    const conflict = activityConflictResponse(error);
    if (conflict) return conflict;
    if (error instanceof ActivityCalendarNotFoundError) {
      return json({ error: "calendar_not_found", message: error.message }, 404);
    }
    return externalApiError("google", "活動記録の開始", error);
  }
}
