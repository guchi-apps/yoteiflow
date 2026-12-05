import { NextResponse } from "next/server";

import { requireUserId } from "@/lib/auth-user";
import { parseLinkedMailQuery } from "@/lib/linked-mail";
import { listLinkedMails } from "@/services/mail/linked-mails";

/**
 * 予定・移動に紐づけたメール（issue #1843・docs/spec.md §51）。詳細画面を開いたときだけ呼ぶ。
 * 返すのはログイン中の利用者の紐づけだけ（Morrowへはサーバーが持つ利用者のメールを渡す）。
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const query = parseLinkedMailQuery(params.get("kind"), params.get("targetId"));
  if (!query) return NextResponse.json({ error: "invalid_query" }, { status: 400 });

  const result = await listLinkedMails(userId, query.kind, query.targetId);
  if (!result.ok) return NextResponse.json({ error: "failed" }, { status: 502 });
  return NextResponse.json({ mails: result.mails });
}
