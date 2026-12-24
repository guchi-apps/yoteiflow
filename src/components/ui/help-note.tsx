import { CircleHelp } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 優先度の低い説明を、見出し横の「?」を押したときだけ出す（issue #2049）。
 *
 * ツールチップにしないのは、スマートフォンでは開けないため。`details` なのでJSの状態を持たず、
 * キーボードでも開ける。
 */
export function HelpNote({
  title,
  children,
  className,
}: {
  /** 「?」の左に出す見出し。省くと「?」だけになる。 */
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details className={cn("min-w-0", className)}>
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
        {title}
        <CircleHelp aria-hidden className="size-4 shrink-0 text-on-surface-variant" />
        <span className="sr-only">説明を開く</span>
      </summary>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{children}</p>
    </details>
  );
}
