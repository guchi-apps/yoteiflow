"use client";

import { ExternalLink, Mail } from "lucide-react";
import { useEffect, useState } from "react";

import { linkedMailRow, linkedMailUrl, type LinkedMail, type LinkedMailKind } from "@/lib/linked-mail";
import { cn } from "@/lib/utils";

type State = { key: string; mails: LinkedMail[] } | { key: string; failed: true };

/**
 * 予定・移動に紐づけたメール（issue #1843・docs/spec.md §51）。
 *
 * 詳細を開いたときだけMorrowへ問い合わせる。紐づけが無い・オフラインのときは何も出さない。
 * 紐づけ・解除はMorrowで行うため、行は素の <a> でMorrowのメール画面を開くだけにする。
 */
export function LinkedMailSection({
  kind,
  targetId,
  timeZone,
  offline,
}: {
  kind: LinkedMailKind;
  targetId: string;
  timeZone: string;
  offline: boolean;
}) {
  const [state, setState] = useState<State | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${kind}:${targetId}`;

  useEffect(() => {
    if (offline) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ kind, targetId });
    fetch(`/api/linked-mails?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const { mails } = (await response.json()) as { mails: LinkedMail[] };
        setState({ key, mails });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ key, failed: true });
      });
    return () => controller.abort();
  }, [kind, targetId, key, offline, attempt]);

  // 開いている項目が切り替わった直後は、前の項目の結果を出さない
  if (offline || !state || state.key !== key) return null;
  if ("mails" in state && state.mails.length === 0) return null;

  return (
    <section aria-label="紐づいたメール" className="flex min-w-0 flex-col gap-1.5">
      <h3 className="type-body-small text-on-surface-variant">紐づいたメール</h3>
      {"failed" in state ? (
        <p className="type-body-small flex flex-wrap items-center gap-x-3 text-error">
          メールを取得できませんでした。
          <button
            type="button"
            className="py-1 text-primary underline underline-offset-3"
            onClick={() => {
              setState(null);
              setAttempt((value) => value + 1);
            }}
          >
            もう一度試す
          </button>
        </p>
      ) : (
        state.mails.map((mail, index) => {
          const { title, caption } = linkedMailRow(mail, timeZone);
          const missing = mail.status === "not_found";
          return (
            <a
              key={`${mail.messageId}:${index}`}
              href={linkedMailUrl(mail.messageId)}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                "flex min-w-0 items-center gap-3 rounded-md py-2 pr-2 pl-3 text-left text-sm",
                missing ? "bg-surface-container text-on-surface-variant" : "bg-secondary-container/40 text-on-surface",
              )}
            >
              <Mail className="size-4 shrink-0 text-on-surface-variant" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-bold">{title}</span>
                {caption && <span className="type-body-small break-words text-on-surface-variant">{caption}</span>}
              </span>
              <ExternalLink className="size-4 shrink-0 opacity-70" />
            </a>
          );
        })
      )}
    </section>
  );
}
