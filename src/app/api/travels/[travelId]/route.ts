import { NextResponse } from "next/server";

import { requireUserId } from "@/lib/auth-user";
import { attachBringItemsForEvent } from "@/services/task-links/bring-items";
import {
  attachTravelNotificationSettings,
  listEventNotificationSettings,
} from "@/services/calendar/event-notification-settings";
import {
  deleteTravel,
  getTravel,
  toTravelItem,
  TravelLinkChangedError,
  updateTravel,
  validateTravelInput,
  type TravelWriteInput,
} from "@/services/travel/plans";

/** 移動を1件返す。記録の画面から表示画面を開くために使う（issue #2004）。DaySpanのDBだけを読む。 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ travelId: string }> },
) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { travelId } = await params;
  const plan = await getTravel(userId, travelId);
  if (!plan) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const settings = await listEventNotificationSettings(userId);
  const [travel] = attachTravelNotificationSettings([toTravelItem(plan)], settings);
  return NextResponse.json({ travel });
}

/** 移動を書き換える。Google側へ書き出してある予定も同じ内容へ揃える（docs/spec.md §29）。 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ travelId: string }> },
) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { travelId } = await params;
  const body = (await request.json()) as Partial<TravelWriteInput> & { expectLinkedEventId?: unknown };
  const expectLinkedEventId = typeof body.expectLinkedEventId === "string" ? body.expectLinkedEventId : null;

  const invalid = validateTravelInput(body);
  if (invalid) {
    return NextResponse.json({ error: "invalid_request", message: invalid }, { status: 400 });
  }

  try {
    const result = await updateTravel(userId, travelId, {
      origin: body.origin!,
      destination: body.destination!,
      via: body.via ?? null,
      mode: body.mode!,
      departAt: body.departAt!,
      arriveAt: body.arriveAt!,
      note: body.note ?? null,
      routeDetail: body.routeDetail,
      estimated: body.estimated ?? false,
      estimateSource: body.estimateSource,
      searchPurpose: body.searchPurpose,
      searchMarginMinutes: body.searchMarginMinutes,
      searchEvent: body.searchEvent,
    }, expectLinkedEventId ? { linkedEventId: expectLinkedEventId } : undefined);

    // 他人の移動を指されても解決できないよう、取得は必ずuserIdで絞っている。
    if (!result) return NextResponse.json({ error: "not_found" }, { status: 404 });

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof TravelLinkChangedError) {
      return NextResponse.json({ error: "link_changed", message: error.message }, { status: 409 });
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error("[dayspan] travel update failed:", message);
    return NextResponse.json({ error: "travel_update_failed", message }, { status: 400 });
  }
}

/** 移動を消す。Googleへ書き出してあった予定も消す。 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ travelId: string }> },
) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { travelId } = await params;

  try {
    const linkedEventId = (await getTravel(userId, travelId))?.linkedEventId ?? null;
    const deleted = await deleteTravel(userId, travelId);
    if (!deleted) return NextResponse.json({ error: "not_found" }, { status: 404 });
    // 紐づけを外された持ち物の期限は、予定の開始へ戻す（issue #1681）。失敗しても削除は成功のまま。
    // 勤務同期の自動削除（deleteTravel の直接呼び出し）は対象外にし、Googleの取得を増やさない。
    if (linkedEventId) {
      await attachBringItemsForEvent(userId, linkedEventId, null).catch((error) =>
        console.error("[dayspan] bring item reattach after travel delete failed:", error),
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    // Googleの削除に失敗したときはDaySpan側の行も残している。もう一度押せばやり直せる。
    const message = error instanceof Error ? error.message : String(error);
    console.error("[dayspan] travel delete failed:", message);
    return NextResponse.json({ error: "travel_delete_failed", message }, { status: 502 });
  }
}
