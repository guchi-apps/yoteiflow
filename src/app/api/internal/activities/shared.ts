import { parseExpected } from "@/app/api/activities/shared";
import { db } from "@/lib/db";
import { resolveInternalUserId } from "@/lib/internal-auth";
import type { ExpectedRunning } from "@/services/activity/running";

/** 対象ユーザーと設定タイムゾーン。引けなければそのまま返す応答。 */
export async function resolveActivityContext(
  request: Request,
): Promise<{ userId: string; timeZone: string } | Response> {
  const userId = await resolveInternalUserId(request);
  if (!userId) return json({ error: "target_user_not_resolvable" }, 500);

  const setting = await db.uiSetting.findUnique({
    where: { userId },
    select: { timeZone: true },
  });

  return { userId, timeZone: setting?.timeZone ?? "Asia/Tokyo" };
}

export async function readJson<T>(request: Request): Promise<T | null> {
  const body: unknown = await request.json().catch(() => null);
  return body && typeof body === "object" ? (body as T) : null;
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * 操作が向けられた記録の指定。内部APIでは必須にする（会話の道具が古い状態をもとに、
 * あとから始まった別の記録を止める・書き換えるのを防ぐ）。
 */
export function requireExpected(body: {
  expectedStartedAt?: unknown;
  expectedTitle?: unknown;
}): ExpectedRunning | null {
  const expected = parseExpected(body.expectedStartedAt, body.expectedTitle);
  return expected?.title !== undefined ? expected : null;
}
