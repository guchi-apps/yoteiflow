"use client";

import { Check, ChevronDown, Link2, Play, Square, Unlink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { DepartureTrainCard } from "@/components/activity/departure-train-card";
import { useRunningLink } from "@/components/activity/use-running-link";
import { useSetShellRunning } from "@/components/nav/main-shell";
import { stopRunningActivityNow } from "@/components/nav/stop-running-activity";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { submitActivityOp } from "@/lib/activity-queue/flush";
import { cn } from "@/lib/utils";
import type { PlaceItem } from "@/services/notion/places";
import type { ActivityPresetItem, RunningActivityItem } from "@/types/activity";
import type { ActivityLinkItem, TravelItem } from "@/types/calendar";

import { formatElapsed } from "./activity-format";
import { readErrorMessage } from "./response-error";
import type { TouchedRange } from "./use-calendar-chunks";
import { useSecondNowIso } from "./use-clock";

/** 最初に選んでおく項目。無ければ先頭の項目。 */
const DEFAULT_ITEM_NAME = "移動";

const QUEUED_MESSAGE = "端末にためました。通信が戻ると同期します。";

type Data = {
  presets: ActivityPresetItem[];
  running: RunningActivityItem | null;
  records: ActivityLinkItem[];
};

/**
 * 移動の表示画面の「活動記録」カード（issue #1810・docs/spec.md §29）。
 *
 * この移動の記録を始める・止める・紐づいた記録を見る。移動との紐づけは停止した時点で
 * サーバーが作るため、下の帯やロック画面など、どこから止めても紐づく。
 */
export function TravelActivitySection({
  travel,
  timeZone,
  readOnly,
  onChanged,
  places,
  onApplied,
}: {
  travel: TravelItem;
  timeZone: string;
  readOnly: boolean;
  /** 記録の予定や紐づけが変わったとき。変わった期間を取り直してもらう。 */
  onChanged: (touched: TouchedRange[] | null) => void;
  places?: PlaceItem[];
  /** 電車の提案で移動を差し替えたあと（issue #1990）。表示中の移動が古くなるので閉じて取り直してもらう。 */
  onApplied?: (touched: TouchedRange[] | null) => void;
}) {
  const router = useRouter();
  const setShellRunning = useSetShellRunning();
  const [data, setData] = useState<Data | null>(null);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const reload = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    if (readOnly) return;
    let cancelled = false;
    fetch(`/api/travels/${travel.id}/activity`)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const next = (await response.json()) as Data;
        if (!cancelled) setData(next);
      })
      .catch(() => {
        if (!cancelled) setMessage("活動記録を読み込めませんでした。");
      });
    return () => {
      cancelled = true;
    };
  }, [travel.id, readOnly, version]);

  const preset =
    data?.presets.find((item) => item.id === presetId) ??
    data?.presets.find((item) => item.name === DEFAULT_ITEM_NAME) ??
    data?.presets[0] ??
    null;
  const running = data?.running ?? null;
  const runningHere = running !== null && running.travelId === travel.id;
  const records = data?.records ?? [];
  const disabled = readOnly || busy || !preset;
  // 別の記録をしている間は、切り替えずにこの移動へ紐づけられる（issue #1839）
  const linkable = running !== null && !runningHere;
  const runningLink = useRunningLink(running?.startedAt ?? null, readOnly);

  const setLink = async (target: Parameters<typeof runningLink.save>[0]) => {
    if (await runningLink.save(target)) reload();
  };

  const start = async () => {
    if (!preset) return;
    setBusy(true);
    setMessage(null);
    const previous = running;
    try {
      const result = await submitActivityOp(
        { kind: "start", presetId: preset.id, title: preset.name, travelId: travel.id },
        running,
        false,
      );
      if (result.status === "error") {
        setMessage(result.message);
        return;
      }
      if (result.status === "queued") setMessage(QUEUED_MESSAGE);
      const startedAt = result.status === "done" ? result.running?.startedAt : undefined;
      setShellRunning({ title: preset.name, startedAt: startedAt ?? new Date().toISOString() });
      // 切り替えでは前の記録が予定になるため、その時間帯も取り直す
      if (previous) onChanged([{ start: previous.startedAt, end: new Date().toISOString() }]);
      router.refresh();
      reload();
    } catch {
      setMessage("記録を始められませんでした。");
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!running) return;
    setBusy(true);
    setMessage(null);
    const result = await stopRunningActivityNow(running, false);
    if (!result.ok) {
      setMessage(result.message);
    } else {
      if (result.queued) setMessage(QUEUED_MESSAGE);
      setShellRunning(null);
      onChanged([{ start: running.startedAt, end: new Date().toISOString() }]);
      router.refresh();
      reload();
    }
    setBusy(false);
  };

  const unlink = async (record: ActivityLinkItem) => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/activity-links/${record.id}`, { method: "DELETE" });
      if (!response.ok) {
        setMessage(await readErrorMessage(response, "紐づけを外せませんでした。"));
        return;
      }
      onChanged([{ start: record.recordStart, end: record.recordEnd }]);
      reload();
    } catch {
      setMessage("通信できませんでした。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-outline-variant bg-surface-container-lowest p-3">
      <div className="flex justify-between gap-2 type-body-small text-on-surface-variant">
        <span>活動記録</span>
        {runningHere && <span>開始 {formatClock(running.startedAt, timeZone)}</span>}
      </div>

      {records.map((record) => (
        <div
          key={record.id}
          className="flex items-center gap-1 rounded-md border border-outline-variant py-1 pr-1 pl-2.5"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium">{record.recordTitle}</span>
            <span className="type-body-small text-on-surface-variant">
              {formatSpan(record, timeZone)}
            </span>
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="この記録の紐づけを外す"
            disabled={readOnly || busy}
            onClick={() => unlink(record)}
          >
            <Unlink className="size-4" />
          </Button>
        </div>
      ))}

      {linkable && (
        <>
          <Button
            className="h-11"
            disabled={readOnly || busy || runningLink.busy || !runningLink.loaded}
            onClick={() => void setLink({ kind: "travel", travelId: travel.id })}
          >
            <Link2 className="size-4" aria-hidden />
            <span className="truncate">記録中の「{running.title}」をこの移動に紐づける</span>
          </Button>
          {runningLink.link && (
            <p className="type-body-small text-on-surface-variant">
              いまは「{runningLink.link.title}」に紐づける設定です。押すと付け替えます。
            </p>
          )}
        </>
      )}

      {runningHere ? (
        <>
          <RunningRow running={running} disabled={readOnly || busy} onStop={stop} />
          <p className="type-body-small text-on-surface-variant">停止すると、この移動に紐づきます。</p>
          <Button
            variant="ghost"
            size="sm"
            disabled={readOnly || busy || runningLink.busy}
            onClick={() => void setLink(null)}
          >
            <Unlink className="size-4" aria-hidden />
            紐づけを外す
          </Button>
        </>
      ) : records.length > 0 ? (
        <Button variant="ghost" disabled={disabled} onClick={start}>
          <Play className="size-4" aria-hidden />
          もう一度記録する
        </Button>
      ) : (
        <div className="flex gap-0.5">
          <Button
            variant={linkable ? "outline" : "default"}
            className="h-11 min-w-0 flex-1 rounded-r-xs"
            disabled={disabled}
            onClick={start}
          >
            <Play className="size-4" aria-hidden />
            <span className="truncate">「{preset?.name ?? DEFAULT_ITEM_NAME}」の記録を開始</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant={linkable ? "outline" : "default"}
                className="h-11 w-12 rounded-l-xs"
                aria-label="記録する項目を選ぶ"
                disabled={disabled}
              >
                <ChevronDown className="size-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {data?.presets.map((item) => (
                <DropdownMenuItem key={item.id} onSelect={() => setPresetId(item.id)}>
                  <Check className={item.id === preset?.id ? "" : "invisible"} aria-hidden />
                  {item.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {runningHere && !readOnly && (
        <DepartureTrainCard
          runningKey={`${running.title}:${running.startedAt}`}
          travelId={travel.id}
          places={places}
          onApplied={onApplied}
        />
      )}

      {runningLink.error && <p className="text-xs text-destructive">{runningLink.error}</p>}
      {running && !runningHere && (
        <p className="type-body-small text-on-surface-variant">
          いま「{running.title}」を記録中です。開始すると「{running.title}」を終了して切り替えます。
        </p>
      )}
      {message && (
        <p
          className={cn(
            "text-xs",
            message === QUEUED_MESSAGE ? "text-on-surface-variant" : "text-destructive",
          )}
        >
          {message}
        </p>
      )}
    </div>
  );
}

/** 経過時間は秒まで。毎秒の描き直しをこの行だけに閉じる。 */
export function RunningRow({
  running,
  disabled,
  onStop,
}: {
  running: RunningActivityItem;
  disabled: boolean;
  onStop: () => void;
}) {
  const nowIso = useSecondNowIso();

  return (
    <div className="flex items-center gap-3">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-error" aria-hidden />
          <span className="truncate">「{running.title}」を記録中</span>
        </span>
        <span className="type-title-large tabular-nums">
          {nowIso ? formatElapsed(running.startedAt, nowIso, true) : "--"}
        </span>
      </span>
      <Button variant="destructive" className="h-11" disabled={disabled} onClick={onStop}>
        <Square className="size-4" aria-hidden />
        停止
      </Button>
    </div>
  );
}

export function formatClock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

/** 「11/30 06:20–07:03（43分）」 */
export function formatSpan(record: ActivityLinkItem, timeZone: string): string {
  const date = new Intl.DateTimeFormat("ja-JP", {
    timeZone,
    month: "numeric",
    day: "numeric",
  }).format(new Date(record.recordStart));
  const minutes = Math.max(
    1,
    Math.round(
      (new Date(record.recordEnd).getTime() - new Date(record.recordStart).getTime()) / 60_000,
    ),
  );
  return `${date} ${formatClock(record.recordStart, timeZone)}–${formatClock(record.recordEnd, timeZone)}（${minutes}分）`;
}
