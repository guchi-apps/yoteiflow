import { MORROW_BASE_URL } from "@/lib/linkify";
import { isMailMessageId } from "@/lib/mail-link";

/**
 * 予定・移動に紐づけたメール（issue #1843・docs/spec.md §51）。外部I/Oを持たない部分。
 *
 * 紐づけの正はMorrowで、YoteiFlowは保存しない。詳細画面を開いたときにMorrowへ問い合わせた
 * 応答をここで読み解き、画面の行にする。
 */

export type LinkedMailKind = "event" | "travel";

/** `not_found` は移動・削除されて引けないメール、`error` はそのメールだけ一時的に読めなかったもの。 */
export type LinkedMailStatus = "ok" | "not_found" | "error";

export type LinkedMail = {
  /** アーカイブなどで移った場合はMorrowが返す今のID。 */
  messageId: string;
  status: LinkedMailStatus;
  subject: string | null;
  from: string | null;
  receivedAt: string | null;
};

/** Morrowが返すのは最大10件（取り決め）。超えた分は読まない。 */
export const LINKED_MAIL_MAX = 10;

const MAX_TARGET_ID = 200;

/** 画面からの問い合わせを検証する。形が違えば null。 */
export function parseLinkedMailQuery(
  kind: string | null,
  targetId: string | null,
): { kind: LinkedMailKind; targetId: string } | null {
  if (kind !== "event" && kind !== "travel") return null;
  if (!targetId || targetId.length > MAX_TARGET_ID || /[\s\u0000-\u001f\u007f]/.test(targetId)) return null;
  return { kind, targetId };
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const flat = value.replace(/\s+/g, " ").trim();
  return flat === "" ? null : flat.slice(0, 300);
}

/** Morrowの応答を読む。全体の形が違えば null（取得できなかった扱い）。読めない行は落とす。 */
export function parseLinkedMails(body: unknown): LinkedMail[] | null {
  if (!body || typeof body !== "object") return null;
  const { ok, mails } = body as { ok?: unknown; mails?: unknown };
  if (ok !== true || !Array.isArray(mails)) return null;

  const result: LinkedMail[] = [];
  for (const row of mails) {
    if (!row || typeof row !== "object") continue;
    const mail = row as Record<string, unknown>;
    // IDはMorrowの画面のURLになるため、AIDEのIDの文字の範囲だけを受ける
    if (!isMailMessageId(mail.messageId) || mail.messageId === "." || mail.messageId === "..") continue;
    const status: LinkedMailStatus =
      mail.status === "ok" || mail.status === "not_found" ? mail.status : "error";
    const readable = status === "ok";
    const receivedAt = readable ? textOrNull(mail.receivedAt) : null;
    result.push({
      messageId: mail.messageId,
      status,
      subject: readable ? textOrNull(mail.subject) : null,
      from: readable ? textOrNull(mail.from) : null,
      receivedAt: receivedAt && !Number.isNaN(Date.parse(receivedAt)) ? receivedAt : null,
    });
    if (result.length >= LINKED_MAIL_MAX) break;
  }
  return result;
}

/** Morrowのメール画面。引けないメールもここで紐づけを解除できる。 */
export function linkedMailUrl(messageId: string): string {
  return `${MORROW_BASE_URL}/mail/${encodeURIComponent(messageId)}`;
}

/** 行の2段の文字。 */
export function linkedMailRow(mail: LinkedMail, timeZone: string): { title: string; caption: string } {
  if (mail.status === "not_found") {
    return { title: "件名を取得できません", caption: "移動・削除された可能性があります" };
  }
  if (mail.status === "error") {
    return { title: "件名を取得できませんでした", caption: "時間をおいて開き直してください" };
  }
  const parts: string[] = [];
  if (mail.from) parts.push(mail.from);
  if (mail.receivedAt) {
    const date = new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric" }).format(
      new Date(mail.receivedAt),
    );
    parts.push(`${date} 受信`);
  }
  return { title: mail.subject ?? "（件名なし）", caption: parts.join("\u3000") };
}
