import { NextResponse, after } from "next/server";

import { externalApiError } from "@/lib/api-error";
import { notifyLiveActivity } from "@/services/live-activity/notify";
import { requireUserId } from "@/lib/auth-user";
import { db } from "@/lib/db";
import { ACTIVITY_NAME_MAX_LENGTH } from "@/services/activity/presets";
import { activityConflictResponse } from "@/app/api/activities/shared";
import { ActivityCalendarNotFoundError, startActivity } from "@/services/activity/running";
import { listActivityCalendarIds } from "@/services/activity/settings";

type Body = {
  /** 選択肢から始める場合。記録する名前は選択肢のものになる。 */
  presetId?: string;
  /** 選択肢に無いことを自由に入力して記録する場合。 */
  title?: string;
  /** 開始時刻（ISO 8601）。押し忘れて後から始めるとき以外は送らない。 */
  startedAt?: string;
  /** 移動の詳細から始めた場合の移動（issue #1810）。停止した記録をこの移動へ紐づける。 */
  travelId?: string;
  /** 予定の詳細から始めた場合の予定（issue #2029）。停止した記録をこの予定へ紐づける。 */
  planned?: { calendarId?: unknown; eventId?: unknown; title?: unknown };
};

/**
 * 記録を始める（docs/spec.md §27）。
 *
 * すでに記録中なら、そこまでを予定にしてから新しい記録を始める。切り替えのたびに
 * 止める操作を挟ませると、記録が途切れた時間帯ができるため。
 */
export async function POST(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as Body;

  // 開始時刻は既定ではサーバーの時計で決める。端末の時計がずれていると、記録した時間帯
  // そのものがずれた予定になるため。押し忘れて後から始めるときだけ startedAt を受け、
  // それでも未来は受けない（サービス側の resolveRecordTime）。
  // 保存先は項目ごとではなく記録全体で1つのため、ここでは受け取らない（設定から選ぶ）。
  let title = body.title?.trim() ?? "";

  const startedAt = body.startedAt ? new Date(body.startedAt) : undefined;
  if (startedAt && Number.isNaN(startedAt.getTime())) {
    return NextResponse.json({ error: "startedAt is invalid" }, { status: 400 });
  }

  if (body.presetId) {
    const preset = await db.activityPreset.findFirst({
      where: { id: body.presetId, userId },
    });
    if (!preset) {
      return NextResponse.json({ error: "preset_not_found" }, { status: 404 });
    }
    title = preset.name;
  }

  if (!title) {
    return NextResponse.json({ error: "presetId or title is required" }, { status: 400 });
  }
  if (title.length > ACTIVITY_NAME_MAX_LENGTH) {
    return NextResponse.json(
      { error: "title_too_long", message: `${ACTIVITY_NAME_MAX_LENGTH}文字以内で入力してください。` },
      { status: 400 },
    );
  }

  // 本人の移動でなければ紐づけずに始める。断ると、ためた開始の再送中に移動が消えた場合に
  // 記録そのものが同期できなくなる。
  const travel = body.travelId
    ? await db.travelPlan.findFirst({ where: { id: body.travelId, userId }, select: { id: true } })
    : null;

  // 移動と同じく、使えない指定は断らずに紐づけだけ省く。活動記録どうしは紐づけない。
  let planned: { calendarId: string; eventId: string; title: string } | undefined;
  const { calendarId, eventId, title: plannedTitle } = body.planned ?? {};
  if (typeof calendarId === "string" && typeof eventId === "string" && calendarId && eventId) {
    const activityCalendarIds = await listActivityCalendarIds(userId);
    if (!activityCalendarIds.includes(calendarId)) {
      planned = {
        calendarId,
        eventId,
        title: typeof plannedTitle === "string" ? plannedTitle : "",
      };
    }
  }

  try {
    const result = await startActivity(userId, {
      title,
      startedAt,
      travelId: travel?.id,
      planned,
    });

    // ライブアクティビティへ送る（#971）。応答を待たせないのは、
    // 送信先のプッシュサーバーへの往復が、押してから画面が変わるまでの時間になるため。
    after(async () => {
      // ライブアクティビティ（#971）。切り替えは既存のアクティビティへの更新1通にする
      await notifyLiveActivity(userId, {
        type: "started",
        running: result.running,
        switched: result.saved !== null,
      });
    });

    return NextResponse.json(result);
  } catch (error) {
    const conflict = activityConflictResponse(error);
    if (conflict) return conflict;
    if (error instanceof ActivityCalendarNotFoundError) {
      return NextResponse.json(
        { error: "calendar_not_found", message: error.message },
        { status: 404 },
      );
    }
    // 切り替えでは、前の記録の書き出し（Googleへの作成）で失敗することがある。
    // どちらの失敗かは理由の文面に出るため、まとめて外部APIの失敗として返す。
    return externalApiError("google", "活動記録の開始", error);
  }
}
