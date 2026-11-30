"use client";

import { Mail } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { mailInfoCaption } from "@/lib/mail-link";
import type { TaskItem, TaskMailInfo } from "@/types/calendar";

import { readErrorMessage } from "./response-error";

/** 元メールのアーカイブを頼む。成功したらアーカイブの時刻、失敗したら Error（画面に出す文）。 */
export async function requestTaskMailArchive(task: Pick<TaskItem, "id">): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`/api/tasks/${encodeURIComponent(task.id)}/mail-archive`, { method: "POST" });
  } catch {
    throw new Error("メールをアーカイブできませんでした。通信を確かめてもう一度押してください。");
  }
  if (!response.ok) throw new Error(await readErrorMessage(response, "メールをアーカイブできませんでした。"));
  const body = (await response.json().catch(() => null)) as { archivedAt?: string } | null;
  return body?.archivedAt ?? new Date().toISOString();
}

/**
 * メールから作ったタスクを完了にした直後の「元のメールをアーカイブしますか？」（issue #1793・docs/spec.md §50）。
 * 完了の保存はこの画面を開く前に済んでいる。「しない」を選んでも、表示画面の「元のメール」行からあとで行える。
 */
export function MailArchiveDialog({
  task,
  mail,
  timeZone,
  onArchived,
  onClose,
}: {
  task: Pick<TaskItem, "id">;
  mail: TaskMailInfo;
  timeZone: string;
  /** アーカイブできた（呼び出し側が表示を「アーカイブ済み」へ変える） */
  onArchived: (archivedAt: string) => void;
  onClose: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caption = mailInfoCaption(mail, timeZone);

  // 閉じ切ってから呼び出し元へ返す（開いたままアンマウントすると <body> の pointer-events:none が残ることがある）
  const close = () => {
    setOpen(false);
    setTimeout(onClose, 150);
  };

  const archive = async () => {
    setBusy(true);
    setError(null);
    try {
      const archivedAt = await requestTaskMailArchive(task);
      onArchived(archivedAt);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "メールをアーカイブできませんでした。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && close()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>元のメールをアーカイブしますか？</DialogTitle>
          <DialogDescription>
            このタスクはメールから作られています。受信トレイから外し、Morrowのメール画面の「アーカイブ」へ移します。
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-w-0 items-start gap-2.5 rounded-md border border-outline-variant bg-surface-container-lowest p-3">
          <Mail className="mt-0.5 size-4 shrink-0 text-on-surface-variant" aria-hidden />
          <div className="min-w-0">
            <p className="break-words type-label-large">{mail.subject || "（件名なし）"}</p>
            {caption && <p className="truncate type-body-small text-on-surface-variant">{caption}</p>}
          </div>
        </div>

        {error && <p className="whitespace-pre-line text-sm text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={close}>
            しない
          </Button>
          <Button disabled={busy} onClick={archive}>
            {busy ? "アーカイブ中…" : error ? "もう一度アーカイブする" : "アーカイブする"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
