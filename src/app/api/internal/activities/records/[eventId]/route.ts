import { json, readJson, resolveActivityContext } from "@/app/api/internal/activities/shared";
import { calendarWriteError, externalApiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { requireInternalEventsApiKey } from "@/lib/internal-auth";
import { ACTIVITY_NAME_MAX_LENGTH } from "@/services/activity/presets";
import { listActivityCalendarIds } from "@/services/activity/settings";
import { clearTodayEventsCache } from "@/services/activity/today-cache";
import { resolveGoogleAccountForCalendar } from "@/services/calendar/write-context";
import { getEvent, updateEvent } from "@/services/google-calendar/events";
import {
  mergeActivityRecordUpdate,
  toInternalActivityRecord,
} from "@/services/internal/activities";
import { syncLinksForEvent } from "@/services/task-links/links";
import type { InternalUpdateActivityRecordRequest } from "@/types/internal-api";

/**
 * サーバー間（AIDE）から過去の活動記録を1件直す（issue #1792）。
 *
 * 対象は活動記録の保存先カレンダーの予定に限る（この入口で普通の予定は直せない）。
 * 現在の項目名（`expectedTitle`）を添えさせ、IDの取り違えは何も変えず409にする。
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const unauthorized = await requireInternalEventsApiKey(request);
  if (unauthorized) return unauthorized;

  const body = await readJson<InternalUpdateActivityRecordRequest>(request);
  if (!body) return json({ error: "invalid_json_body" }, 400);
  const calendarId = typeof body.calendarId === "string" ? body.calendarId.trim() : "";
  if (!calendarId) return json({ error: "calendarId is required" }, 400);
  if (typeof body.expectedTitle !== "string") {
    return json({ error: "expectedTitle is required" }, 400);
  }

  const context = await resolveActivityContext(request);
  if (context instanceof Response) return context;
  const { userId, timeZone } = context;

  if (!(await listActivityCalendarIds(userId)).includes(calendarId)) {
    return json(
      { error: "not_activity_record", message: "活動記録の保存先カレンダーではありません。" },
      403,
    );
  }

  const target = await resolveGoogleAccountForCalendar(userId, calendarId);
  if (!target.ok) return calendarWriteError(target.reason);

  const { eventId } = await params;

  try {
    const existing = await getEvent(target.account, calendarId, eventId);
    if (existing.status === "cancelled") return json({ error: "record_not_found" }, 404);

    const currentTitle = (existing.summary ?? "").trim();
    if (currentTitle !== body.expectedTitle.trim()) {
      return json(
        {
          error: "title_mismatch",
          message: "指定した項目名と記録の現在の項目名が一致しないため変更しませんでした。",
          currentTitle,
        },
        409,
      );
    }

    const merged = mergeActivityRecordUpdate(existing, body, {
      timeZone,
      now: new Date(),
      maxTitleLength: ACTIVITY_NAME_MAX_LENGTH,
    });
    if (!merged.ok) return json({ error: merged.error, message: merged.message }, merged.status);

    const { title, start, end } = merged.input;
    await updateEvent(target.account, calendarId, eventId, merged.input);

    // ウィジェットの今日の合計は予定を短時間持ち回して求めている。
    clearTodayEventsCache(userId);
    // 予定との紐づけが持つ記録側の写し（取得範囲外の一覧に出る）も合わせる。
    await db.activityEventLink.updateMany({
      where: { userId, recordEventId: eventId },
      data: { recordTitle: title.slice(0, 191), recordStart: new Date(start), recordEnd: new Date(end) },
    });
    await syncLinksForEvent(userId, eventId, { allDay: false, start, end, title });

    return json({
      record: toInternalActivityRecord(
        { id: eventId, summary: title, start: { dateTime: start }, end: { dateTime: end } },
        calendarId,
        timeZone,
      ),
    });
  } catch (error) {
    return externalApiError("google", "活動記録の更新", error);
  }
}
