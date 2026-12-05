import { db } from "@/lib/db";
import { parseLinkedMails, type LinkedMail, type LinkedMailKind } from "@/lib/linked-mail";
import { MORROW_BASE_URL } from "@/lib/linkify";
import { forgetSharedToken, getSharedToken } from "@/lib/shared-token";

/**
 * 予定・移動に紐づけたメールをMorrowへ問い合わせる（issue #1843・docs/spec.md §51）。**サーバー専用**。
 *
 * 紐づけの正はMorrowのDBで、YoteiFlowは保存しない。渡すのは利用者のメールと予定・移動のIDだけ。
 */

const TOKEN_NAME = "YOTEIFLOW_MAIL_LINKS_TOKEN";
/** Morrow側は全体を15秒で打ち切る。こちらはそれより長く待つ。 */
const TIMEOUT_MS = 20_000;

export type LinkedMailsResult = { ok: true; mails: LinkedMail[] } | { ok: false };

/** まだ使えない構成（未設定・Morrowが未対応）は、紐づけ無しと同じ扱いにして画面に何も出さない。 */
const UNAVAILABLE: LinkedMailsResult = { ok: true, mails: [] };

function morrowBaseUrl(): string | null {
  const configured = (process.env.MORROW_MAIL_LINKS_URL ?? "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  // 本番以外では宛先を明示しない限り呼ばない（開発中のworktreeから本番へ問い合わせない）
  return process.env.NODE_ENV === "production" ? MORROW_BASE_URL : null;
}

export async function listLinkedMails(
  userId: string,
  kind: LinkedMailKind,
  targetId: string,
): Promise<LinkedMailsResult> {
  const baseUrl = morrowBaseUrl();
  if (!baseUrl) return UNAVAILABLE;
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user?.email) return UNAVAILABLE;

  const query = new URLSearchParams({ owner: user.email, kind, targetId });
  return request(`${baseUrl}/api/mail/linked?${query}`);
}

async function request(url: string, retried = false): Promise<LinkedMailsResult> {
  const token = await getSharedToken(TOKEN_NAME, TOKEN_NAME);
  if (!token) return UNAVAILABLE;
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // トークンの再発行へ追随する（1回だけ取り直す）
    if (response.status === 401 && !retried) {
      forgetSharedToken(TOKEN_NAME);
      return request(url, true);
    }
    // 口が無い（Morrowが未反映で404・ログインへの転送）・トークン未設定。URLは持ち主のメールを含むためログへ出さない
    if ([401, 404, 503].includes(response.status) || (response.status >= 300 && response.status < 400)) {
      console.warn(`[dayspan] linked mails: Morrow is not available (HTTP ${response.status})`);
      return UNAVAILABLE;
    }
    const mails = response.ok ? parseLinkedMails(await response.json().catch(() => null)) : null;
    if (!mails) {
      console.error(`[dayspan] linked mails: unexpected response from Morrow (HTTP ${response.status})`);
      return { ok: false };
    }
    return { ok: true, mails };
  } catch (error) {
    console.error("[dayspan] linked mails: request failed", error instanceof Error ? error.name : error);
    return { ok: false };
  }
}
