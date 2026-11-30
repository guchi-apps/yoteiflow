import { createCalendarDateUtils } from "@/components/calendar/item-layout";
import { json, resolveActivityContext } from "@/app/api/internal/activities/shared";
import { externalApiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { requireInternalApiKey } from "@/lib/internal-auth";
import { listActivityCalendarIds } from "@/services/activity/settings";
import { listEvents } from "@/services/google-calendar/events";
import { parseRecordRange, toInternalActivityRecord } from "@/services/internal/activities";
import type { InternalActivityRecord, InternalActivityRecordsResponse } from "@/types/internal-api";

export const dynamic = "force-dynamic";

/**
 * サーバー間（AIDE）から過去の活動記録を一覧する（issue #1792）。
 *
 * 予定の参照（`/api/internal/schedule`）と違い、カレンダーの表示オン・オフによらず
 * 活動記録の保存先だけを読む。記録用カレンダーを非表示にしていても直せるようにするため。
 */
export async function GET(request: Request) {
  const unauthorized = await requireInternalApiKey(request);
  if (unauthorized) return unauthorized;

  const context = await resolveActivityContext(request);
  if (context instanceof Response) return context;
  const { userId, timeZone } = context;

  const params = new URL(request.url).searchParams;
  const range = parseRecordRange(
    params.get("from"),
    params.get("to"),
    createCalendarDateUtils(timeZone).todayKey(),
    timeZone,
  );
  if (!range.ok) return json({ error: range.error }, 400);

  const calendarIds = await listActivityCalendarIds(userId);
  if (calendarIds.length === 0) {
    return json(
      {
        error: "activity_calendar_not_configured",
        message: "設定の活動記録で保存先カレンダーを指定してください。",
      },
      409,
    );
  }

  try {
    const records: InternalActivityRecord[] = [];
    for (const calendarId of calendarIds) {
      const setting = await db.calendarSetting.findFirst({
        where: { userId, calendarId },
        include: { googleAccount: true },
      });
      if (!setting) return json({ error: "calendar_not_found" }, 404);

      const events = await listEvents(setting.googleAccount, calendarId, range);
      for (const event of events) {
        const record = toInternalActivityRecord(event, calendarId, timeZone);
        if (record) records.push(record);
      }
    }
    records.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

    const response: InternalActivityRecordsResponse = {
      timeZone,
      range: { from: range.from, to: range.to },
      records,
    };

    return json(response);
  } catch (error) {
    return externalApiError("google", "活動記録の取得", error);
  }
}
