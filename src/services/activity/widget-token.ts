import { createHash, randomBytes } from "node:crypto";

import { decryptSecret, encryptSecret } from "@/lib/crypto/secret-cipher";
import { db } from "@/lib/db";

/**
 * iPhoneウィジェット（Scriptable）用の読み取りトークン（docs/spec.md §28）。
 *
 * Scriptableはブラウザのログインセッションを持てず、ウィジェットの更新は利用者が
 * 操作していない時点でiOSが走らせる。Supabaseのセッションでは認証できないため、
 * このトークン1本で本人を特定する。できるのは読み取りだけで、ウィジェットに出す面
 * （活動記録・今日の予定・タスク・買い物リスト）に限る。書き込みの経路は持たない。
 */

/** 見ただけで何のトークンか分かる接頭辞。ログや設定画面で他の値と取り違えないため。 */
const TOKEN_PREFIX = "dswgt_";

/** 乱数の長さ（バイト）。base64urlで43文字になる。 */
const TOKEN_BYTES = 32;

export type WidgetTokenInfo = {
  token: string;
  createdAt: string;
  lastUsedAt: string | null;
};

/**
 * 発行済みのトークンを復号して返す。無ければ null。
 *
 * ハッシュだけを持つ方式にすると、台本をコピーできるのは発行直後の1回だけになる。
 * トークンは台本の中へ埋め込んで配るため、機種変更や台本の作り直しのたびに発行し直すと
 * 他の端末のウィジェットが黙って動かなくなる。DBにはGoogle・Notionのトークンを同じ方式で
 * 暗号化して置いており、それらより弱い読み取り専用のトークンを別方式にする理由が無い。
 */
export async function getWidgetToken(userId: string): Promise<WidgetTokenInfo | null> {
  const row = await db.widgetToken.findUnique({ where: { userId } });
  if (!row) return null;

  return {
    token: decryptSecret(row.token),
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

/**
 * トークンからユーザーを引く。合わなければ null。
 *
 * 引くのはハッシュ側。暗号文はIVが毎回変わるため、同じトークンでも値が一致しない。
 */
export async function resolveUserIdByWidgetToken(token: string): Promise<string | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;

  const row = await db.widgetToken.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true, userId: true },
  });
  if (!row) return null;

  // 最終利用日時の更新はウィジェットの表示を妨げない。失敗しても記録の取得は続ける。
  await db.widgetToken
    .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
    .catch(() => null);

  return row.userId;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * トークンを失効させる（端末の紛失・流出への備え）。行を消すだけで、次にアプリが
 * `getOrIssueWidgetToken()` を呼んだときに新しい値が発行される。
 */
export async function revokeWidgetToken(userId: string): Promise<void> {
  await db.widgetToken.deleteMany({ where: { userId } });
}

/**
 * 発行済みのトークンを返し、無ければ発行する（iOSアプリのウィジェット用）。
 *
 * 作り直さない。アプリは起動・復帰のたびにこれを呼ぶため、作り直すと他の端末のウィジェットが
 * 黙って動かなくなる。
 */
export async function getOrIssueWidgetToken(userId: string): Promise<string> {
  const existing = await getWidgetToken(userId);
  if (existing) return existing.token;

  const token = `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
  try {
    await db.widgetToken.create({
      data: { userId, tokenHash: hashToken(token), token: encryptSecret(token) },
    });
  } catch (error) {
    // 失効の直後は複数の端末が同時に取りに来る。先に作られた（userId の一意制約違反）ときは、その値を返す。
    if ((error as { code?: string } | null)?.code !== "P2002") throw error;
    const created = await getWidgetToken(userId);
    if (!created) throw error;
    return created.token;
  }
  return token;
}
