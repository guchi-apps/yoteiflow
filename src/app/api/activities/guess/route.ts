import { NextResponse } from "next/server";

import { requireUserId } from "@/lib/auth-user";
import { loadActivityGuess } from "@/services/activity/guess";

/**
 * 「今の活動」の推測を返す（issue #1983・docs/spec.md §27）。
 *
 * 記録画面の表示を待たせないよう、ページとは別に後から取る。推測できなければ `{ guess: null }`。
 */
export async function GET() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const guess = await loadActivityGuess(userId);
    return NextResponse.json({ guess });
  } catch (error) {
    // 推測は無くても記録はできる。画面には出さず、ログにだけ残す。
    console.error("[dayspan] activity guess failed:", error);
    return NextResponse.json({ guess: null });
  }
}
