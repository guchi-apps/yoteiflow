import type { TaskItem, TaskMailInfo } from "@/types/calendar";

/**
 * メールから作ったタスクの元メール（issue #1793・docs/spec.md §50）。外部I/Oを持たない部分。
 *
 * 紐づけはMorrowのメール画面から作ったタスクだけに付く（内部タスクAPIの `sourceMail`）。
 * 完了した直後に、まだアーカイブしていなければ「元のメールをアーカイブしますか？」を出す。
 */

/** 内部タスクAPIで受け取る元メール。 */
export type SourceMailInput = {
  messageId: string;
  subject: string;
  from: string | null;
  receivedAt: string | null;
};

export class SourceMailInputError extends Error {}

const MAX_MESSAGE_ID = 400;
const MAX_SUBJECT = 300;
const MAX_FROM = 200;

/**
 * AIDEのメッセージID（Gmailは16進、IMAPは `<フォルダ>.<UIDVALIDITY>.<UID>`）。AIDEの `isMessageId()` と同じ文字の範囲。
 */
export function isMailMessageId(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_MESSAGE_ID && /^[A-Za-z0-9_.~-]{1,400}$/.test(value);
}

/** `sourceMail` を検証する。未指定（undefined）は null。形が違えば `SourceMailInputError`。 */
export function parseSourceMail(value: unknown): SourceMailInput | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new SourceMailInputError("invalid_source_mail");
  const body = value as Record<string, unknown>;
  const unknown = Object.keys(body).filter((key) => !["messageId", "subject", "from", "receivedAt"].includes(key));
  if (unknown.length) throw new SourceMailInputError(`unknown_field:sourceMail.${unknown[0]}`);
  if (!isMailMessageId(body.messageId)) throw new SourceMailInputError("invalid_source_mail_message_id");
  if (body.subject !== undefined && body.subject !== null && typeof body.subject !== "string") {
    throw new SourceMailInputError("invalid_source_mail_subject");
  }
  if (body.from !== undefined && body.from !== null && typeof body.from !== "string") {
    throw new SourceMailInputError("invalid_source_mail_from");
  }
  let receivedAt: string | null = null;
  if (body.receivedAt !== undefined && body.receivedAt !== null) {
    if (typeof body.receivedAt !== "string" || Number.isNaN(Date.parse(body.receivedAt))) {
      throw new SourceMailInputError("invalid_source_mail_received_at");
    }
    receivedAt = new Date(body.receivedAt).toISOString();
  }
  // 長い件名・差出人は断らずに切る（表示用の写しで、切っても紐づけは成り立つ）
  const subject = clip(typeof body.subject === "string" ? body.subject : "", MAX_SUBJECT);
  const from = typeof body.from === "string" ? clip(body.from, MAX_FROM) : "";
  return { messageId: body.messageId, subject, from: from === "" ? null : from, receivedAt };
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) : flat;
}

/**
 * 完了にした直後に、元メールのアーカイブを確かめるか。
 * 完了を外したとき・対応しないにしたとき・紐づけが無い・すでにアーカイブ済み・端末にためただけで
 * まだ保存できていないときは出さない。
 */
export function shouldAskMailArchive(
  task: Pick<TaskItem, "mail">,
  done: boolean,
  result: TaskToggleResult,
): boolean {
  return done && result === "saved" && Boolean(task.mail) && !task.mail?.archivedAt;
}

/** 完了の切り替えの結果。`queued` は端末にためた（オフライン中・先にためた操作がある）。 */
export type TaskToggleResult = "saved" | "queued";

/** 表示画面の「元のメール」行の2行目（差出人・受信日）。 */
export function mailInfoCaption(mail: TaskMailInfo, timeZone: string): string {
  const parts: string[] = [];
  if (mail.from) parts.push(mail.from);
  if (mail.receivedAt) {
    const date = new Date(mail.receivedAt);
    if (!Number.isNaN(date.getTime())) {
      parts.push(`${new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric" }).format(date)} 受信`);
    }
  }
  return parts.join(" ・ ");
}

/** AIDEのアーカイブ口の応答を、画面へ返す結果に直す。 */
export type MailArchiveResult =
  | { ok: true }
  | { ok: false; kind: "unconfigured" | "not_found" | "not_owner" | "failed"; message: string };

export function interpretArchiveResponse(status: number, body: unknown): MailArchiveResult {
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  if (status >= 200 && status < 300 && body && typeof body === "object" && (body as { ok?: unknown }).ok === true) {
    return { ok: true };
  }
  if (status === 404 || error === "not_found") {
    return { ok: false, kind: "not_found", message: "元のメールが見つかりませんでした。削除されたか、別のアカウントのメールかもしれません。" };
  }
  if (status === 403 || error === "not_owner") {
    return { ok: false, kind: "not_owner", message: "このメールはアーカイブできません（メールボックスの持ち主が違います）。" };
  }
  if (status === 503 || status === 401) {
    return { ok: false, kind: "unconfigured", message: "メールのアーカイブはまだ使えません（AIDE側の設定が済んでいません）。" };
  }
  return { ok: false, kind: "failed", message: "メールをアーカイブできませんでした。時間をおいてもう一度押してください。" };
}
