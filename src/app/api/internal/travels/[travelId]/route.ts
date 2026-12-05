import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import {
  requireInternalApiKey,
  requireInternalEventsApiKey,
  resolveInternalUserId,
} from "@/lib/internal-auth";
import { parseTravelNotePatch, runTravelNoteUpdate } from "@/services/internal/travel-note";
import { exportTravelToGoogle } from "@/services/travel/google-sync";
import { getTimeZone, getTravel, toTravelItem } from "@/services/travel/plans";

export const dynamic = "force-dynamic";

/**
 * 移動を1件読み戻す（issue #1432）。`GET /api/internal/schedule` の `travels` と同じ正本（TravelPlan）。
 * 別ユーザーの移動は引けない（`userId` で絞る）。Googleへの書き出し状態は `exported` と
 * `googleCalendarId` / `googleEventId` で分けて返す。
 */
export async function GET(request: Request, { params }: { params: Promise<{ travelId: string }> }) {
  const unauthorized = await requireInternalApiKey(request);
  if (unauthorized) return unauthorized;

  const userId = await resolveInternalUserId(request);
  if (!userId) return json({ error: "target_user_not_resolvable" }, 500);

  const { travelId } = await params;
  const plan = await getTravel(userId, travelId);
  if (!plan) return json({ error: "travel_not_found" }, 404);

  const item = toTravelItem(plan);
  return json(
    {
      travel: {
        id: item.id,
        title: item.title,
        origin: item.origin,
        destination: item.destination,
        via: item.via,
        mode: item.mode,
        start: item.start,
        end: item.end,
        note: item.note,
        estimated: item.estimated,
        estimateSource: item.estimateSource,
        linkedEventId: item.linkedEventId,
        returnLeg: item.returnLeg,
      },
      googleExport: {
        exported: item.exported,
        calendarId: plan.googleCalendarId,
        eventId: plan.googleEventId,
      },
    },
    200,
  );
}

/**
 * 移動のメモだけを置き換える・追記する（issue #1853）。認証は移動の作成と同じ書き込み用の鍵。
 * 時刻・経路などは変えず、通知も作り直さない。Googleへ書き出し済みなら予定の説明にも反映する。
 * メモには予約番号などが入るため、本文もエラーの詳細もログへ出さない。
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ travelId: string }> }) {
  const unauthorized = await requireInternalEventsApiKey(request);
  if (unauthorized) return unauthorized;

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: "invalid_json_body" }, 400);
  }
  const parsed = parseTravelNotePatch(raw);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, 400);

  try {
    const userId = await resolveInternalUserId(request);
    if (!userId) return json({ error: "target_user_not_resolvable" }, 500);

    const { travelId } = await params;
    const outcome = await runTravelNoteUpdate(
      {
        load: (id) => getTravel(userId, id),
        save: async (row, data) => {
          const claimed = await db.travelPlan.updateMany({
            where: { id: row.id, userId, updatedAt: row.updatedAt },
            data,
          });
          return claimed.count === 0 ? null : getTravel(userId, row.id);
        },
        export: async (row) => {
          const result = await exportTravelToGoogle(userId, row, row.googleCalendarId, await getTimeZone(userId));
          if (result.status === "failed") return { status: result.status, message: result.message };
          if (result.status === "skipped") return { status: result.status, reason: result.reason };
          return { status: result.status };
        },
      },
      travelId,
      parsed.change,
    );

    if (outcome.kind === "not_found") return json({ error: "travel_not_found" }, 404);
    if (outcome.kind === "too_long") return json({ error: "note_too_long" }, 400);
    if (outcome.kind === "conflict") return json({ error: "travel_changed" }, 409);

    const { id, note, previousNote, googleExport } = outcome;
    return json({ id, note, previousNote, googleExport }, 200);
  } catch (error) {
    // Prismaの例外メッセージは書き込む値（メモ）を含みうるため、種類だけを残す。
    console.error("[dayspan] internal travel note update failed:", error instanceof Error ? error.name : "unknown");
    return json({ error: "internal_api_failed" }, 500);
  }
}

function json(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
