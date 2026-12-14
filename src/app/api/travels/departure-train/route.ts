import { NextResponse } from "next/server";

import { requireUserId } from "@/lib/auth-user";
import { applyDepartureSuggestion, getDepartureTrain } from "@/services/travel/departure-train";
import { TravelVersionChangedError } from "@/services/travel/plans";

/** 記録中の「移動」に対する電車の変更提案（issue #1990・docs/spec.md §29）。 */
export async function GET() {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  return NextResponse.json(await getDepartureTrain(userId));
}

/** 提案した電車へ移動を差し替える。 */
export async function POST(request: Request) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { travelId?: unknown; trainId?: unknown } | null;
  if (typeof body?.travelId !== "string" || typeof body.trainId !== "string") {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }

  const changed = () =>
    NextResponse.json(
      { error: "suggestion_changed", message: "提案の内容が変わりました。もう一度確かめてください。" },
      { status: 409 },
    );

  try {
    const result = await applyDepartureSuggestion(userId, { travelId: body.travelId, trainId: body.trainId });
    if (!result) return changed();

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof TravelVersionChangedError) return changed();
    const message = error instanceof Error ? error.message : String(error);
    console.error("[dayspan] departure train apply failed:", message);
    return NextResponse.json({ error: "departure_train_failed", message }, { status: 502 });
  }
}
