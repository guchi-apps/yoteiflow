import type { TaskMailLink } from "@prisma/client";

import { db } from "@/lib/db";
import { interpretArchiveResponse, type MailArchiveResult, type SourceMailInput } from "@/lib/mail-link";
import { forgetSharedToken, getSharedToken } from "@/lib/shared-token";
import type { TaskItem } from "@/types/calendar";

/**
 * メールから作ったタスクの元メール（issue #1793・docs/spec.md §50）。**サーバー専用**。
 *
 * 紐づけは内部タスクAPIの作成（`sourceMail`）で付き、DaySpanのDB（`TaskMailLink`）に置く。
 * アーカイブはAIDEのYoteiFlow専用の口（`POST /api/mail/archive`）へ頼む。Gmail/IMAPの資格情報は
 * AIDEに閉じたまま（Morrowと同じ考え方）で、YoteiFlowはメッセージIDと持ち主のメールだけを渡す。
 */

const TOKEN_NAME = "YOTEIFLOW_MAIL_ARCHIVE_TOKEN";
const DEFAULT_AIDE_URL = "https://aide.gucchii.com";
const TIMEOUT_MS = 15_000;

/** 作成したタスクへ元メールを結び付ける。同じタスクへの再送（冪等の再生）では上書きしない。 */
export async function saveTaskMailLink(userId: string, taskId: string, mail: SourceMailInput): Promise<void> {
  await db.taskMailLink.upsert({
    where: { userId_taskId: { userId, taskId } },
    create: {
      userId,
      taskId,
      messageId: mail.messageId,
      subject: mail.subject,
      fromName: mail.from,
      receivedAt: mail.receivedAt ? new Date(mail.receivedAt) : null,
    },
    update: {},
  });
}

export async function listTaskMailLinks(userId: string): Promise<TaskMailLink[]> {
  return db.taskMailLink.findMany({ where: { userId } });
}

/** 一覧のタスクへ元メールを添える。DBだけで決まり外部APIの往復は無い。 */
export function attachMailInfo(tasks: TaskItem[], links: TaskMailLink[]): TaskItem[] {
  if (links.length === 0) return tasks;
  const byTaskId = new Map(links.map((link) => [link.taskId, link]));
  return tasks.map((task) => {
    const link = byTaskId.get(task.id);
    return link
      ? {
          ...task,
          mail: {
            subject: link.subject,
            from: link.fromName,
            receivedAt: link.receivedAt?.toISOString() ?? null,
            archivedAt: link.archivedAt?.toISOString() ?? null,
          },
        }
      : task;
  });
}

/** タスクを消したら紐づけも消す（失敗しても削除そのものは止めない）。 */
export async function deleteTaskMailLink(userId: string, taskId: string): Promise<void> {
  await db.taskMailLink.deleteMany({ where: { userId, taskId } });
}

function aideBaseUrl(): string | null {
  const configured = (process.env.AIDE_MAIL_ARCHIVE_URL ?? "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  // 本番以外では宛先を明示しない限り呼ばない（開発中のworktreeから本番のメールを動かさない）
  return process.env.NODE_ENV === "production" ? DEFAULT_AIDE_URL : null;
}

export type ArchiveTaskMailResult = MailArchiveResult | { ok: false; kind: "no_link"; message: string };

/**
 * タスクの元メールをアーカイブする。持ち主の照合はAIDE側が `owner` と突き合わせて、違えばアーカイブせず断る。
 * アーカイブは冪等で、Morrow側ですでにアーカイブ済みでも成功として返る。
 */
export async function archiveTaskMail(userId: string, taskId: string): Promise<ArchiveTaskMailResult> {
  const [link, user] = await Promise.all([
    db.taskMailLink.findUnique({ where: { userId_taskId: { userId, taskId } } }),
    db.user.findUnique({ where: { id: userId }, select: { email: true } }),
  ]);
  if (!link) return { ok: false, kind: "no_link", message: "このタスクには元のメールがありません。" };
  if (link.archivedAt) return { ok: true };

  const baseUrl = aideBaseUrl();
  if (!baseUrl || !user?.email) return interpretArchiveResponse(503, null);

  const result = await requestArchive(baseUrl, link.messageId, user.email);
  if (result.ok) {
    await db.taskMailLink.updateMany({ where: { id: link.id, archivedAt: null }, data: { archivedAt: new Date() } });
  }
  return result;
}

async function requestArchive(baseUrl: string, messageId: string, owner: string, retried = false): Promise<MailArchiveResult> {
  const token = await getSharedToken(TOKEN_NAME, TOKEN_NAME);
  if (!token) return interpretArchiveResponse(503, null);
  try {
    const response = await fetch(`${baseUrl}/api/mail/archive`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ messageId, owner }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // トークンの再発行へ追随する（StatusHubの判定APIと同じ。1回だけ取り直す）
    if (response.status === 401 && !retried) {
      forgetSharedToken(TOKEN_NAME);
      return requestArchive(baseUrl, messageId, owner, true);
    }
    const body = (await response.json().catch(() => null)) as unknown;
    const result = interpretArchiveResponse(response.status, body);
    if (!result.ok && result.kind === "failed") {
      console.error(`[dayspan] mail archive: AIDE returned HTTP ${response.status}`);
    }
    return result;
  } catch (error) {
    console.error("[dayspan] mail archive: request failed", error instanceof Error ? error.message : error);
    return interpretArchiveResponse(502, null);
  }
}
