import { NextResponse } from "next/server";

import { requireUserId } from "@/lib/auth-user";
import { archiveTaskMail } from "@/services/tasks/mail-link";

/**
 * タスクの元メールをアーカイブする（issue #1793・docs/spec.md §50）。完了の確認ダイアログと、
 * 表示画面の「元のメール」行の「アーカイブする」が呼ぶ。タスクの完了状態とは独立で、完了を戻しても
 * メールは受信トレイへ戻さない。
 */
export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ taskId: string }> }) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { taskId } = await params;
  const result = await archiveTaskMail(userId, taskId);
  if (result.ok) return NextResponse.json({ ok: true, archivedAt: new Date().toISOString() });
  const status =
    result.kind === "no_link" || result.kind === "not_found" ? 404 : result.kind === "not_owner" ? 403 : result.kind === "unconfigured" ? 503 : 502;
  return NextResponse.json({ error: result.kind, message: result.message }, { status });
}
