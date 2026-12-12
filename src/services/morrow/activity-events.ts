import { MORROW_BASE_URL } from "@/lib/linkify";
import {
  buildMorrowActivityEvent,
  classifyActivityKind,
  type MorrowActivityEventType,
} from "@/lib/morrow-activity-event";
import { getSharedToken } from "@/lib/shared-token";
import { getSleepSettings } from "@/services/activity/settings";

const TIMEOUT_MS = 5_000;
const TOKEN_NAME = "YOTEIFLOW_MORROW_EVENTS_TOKEN";

function eventsUrl(): string | null {
  const configured = (process.env.MORROW_EVENTS_URL ?? "").trim();
  if (configured) return configured;
  return process.env.NODE_ENV === "production" ? `${MORROW_BASE_URL}/api/events` : null;
}

/**
 * 活動記録の開始・終了をMorrowの `POST /api/events` へ送る（issue #1972）。
 *
 * ベストエフォート：トークン未設定なら何も送らず、失敗しても例外を投げず記録の操作を続ける
 * （ログだけ残す）。再送の仕組みは持たない。Morrow側が `eventId` で重複を捌ける前提で、
 * 起きた瞬間の合図を知らせるのが目的のため、遅れて届く再送より取りこぼしを許す。
 * 本文には種類コードと記録のidだけを入れる（`morrow-activity-event.ts`）。
 */
export async function notifyMorrowActivity(
  userId: string,
  input: {
    type: MorrowActivityEventType;
    row: { id: string; title: string; startedAt: Date; travelId: string | null };
    occurredAt: Date;
  },
): Promise<void> {
  try {
    const url = eventsUrl();
    if (!url) return;
    const token = await getSharedToken(TOKEN_NAME, TOKEN_NAME);
    if (!token) return;

    const { title: sleepTitle } = await getSleepSettings(userId);
    const body = buildMorrowActivityEvent({
      type: input.type,
      rowId: input.row.id,
      startedAt: input.row.startedAt,
      occurredAt: input.occurredAt,
      kind: classifyActivityKind(input.row, sleepTitle),
    });

    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`[dayspan] morrow activity event failed: HTTP ${response.status}`);
    }
  } catch (error) {
    console.error("[dayspan] morrow activity event failed:", error instanceof Error ? error.message : error);
  }
}
