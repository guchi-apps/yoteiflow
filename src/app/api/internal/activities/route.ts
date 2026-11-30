import { json, resolveActivityContext } from "@/app/api/internal/activities/shared";
import { requireInternalApiKey } from "@/lib/internal-auth";
import { listActivityPresets } from "@/services/activity/presets";
import { getRunningActivity } from "@/services/activity/running";
import { listActivityCalendarIds } from "@/services/activity/settings";
import { toInternalRunning } from "@/services/internal/activities";
import type { InternalActivityStateResponse } from "@/types/internal-api";

export const dynamic = "force-dynamic";

/** サーバー間（AIDE）から、記録中の項目と登録済みの項目を返す（docs/internal-api.md・issue #1792）。 */
export async function GET(request: Request) {
  const unauthorized = await requireInternalApiKey(request);
  if (unauthorized) return unauthorized;

  const context = await resolveActivityContext(request);
  if (context instanceof Response) return context;
  const { userId, timeZone } = context;

  const [running, presets, calendarIds] = await Promise.all([
    getRunningActivity(userId),
    listActivityPresets(userId),
    listActivityCalendarIds(userId),
  ]);

  const response: InternalActivityStateResponse = {
    timeZone,
    running: running ? toInternalRunning(running, timeZone) : null,
    presets: presets.map(({ id, name }) => ({ id, name })),
    recordsAvailable: calendarIds.length > 0,
  };

  return json(response);
}
