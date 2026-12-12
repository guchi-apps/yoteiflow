import { json, resolveActivityContext } from "@/app/api/internal/activities/shared";
import { createCalendarDateUtils } from "@/components/calendar/item-layout";
import { requireInternalApiKey } from "@/lib/internal-auth";
import { getNotionWorkConnection } from "@/services/calendar/write-context";
import { toInternalPendingWork } from "@/services/internal/work-pending";
import { createNotionClient } from "@/services/notion/client";
import { listPendingWorkRecords } from "@/services/notion/work-logs";
import type { InternalPendingWorkResponse } from "@/types/internal-api";

export const dynamic = "force-dynamic";

/**
 * サーバー間（AIDE→Morrow）から、手続きが残っている出張・年休を返す（docs/internal-api.md・issue #1973）。
 *
 * 判定は `/api/work/alerts` と同じ `workTodos()`。あちらは失敗を0件で返すが、ここは
 * 「未申請なし」と取得失敗を混ぜないため、取得できなければ502を返す。
 */
export async function GET(request: Request) {
  const unauthorized = await requireInternalApiKey(request);
  if (unauthorized) return unauthorized;

  const context = await resolveActivityContext(request);
  if (context instanceof Response) return context;
  const { userId, timeZone } = context;

  let connection;
  try {
    connection = await getNotionWorkConnection(userId);
  } catch (error) {
    console.error("[dayspan] internal work pending connection failed:", error);
    return json({ error: "work_unavailable" }, 502);
  }
  if (!connection) return json({ error: "work_database_not_configured" }, 409);

  const today = createCalendarDateUtils(timeZone).todayKey();
  try {
    const pending = await listPendingWorkRecords(createNotionClient(connection), connection);
    const response: InternalPendingWorkResponse = {
      timeZone,
      today,
      records: toInternalPendingWork(pending, today),
    };
    return json(response);
  } catch (error) {
    console.error("[dayspan] internal work pending failed:", error);
    return json({ error: "work_unavailable" }, 502);
  }
}
