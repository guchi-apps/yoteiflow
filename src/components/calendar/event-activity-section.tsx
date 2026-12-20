"use client";

import { Check, ChevronDown, ChevronRight, Link2, Play, Unlink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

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
import { matchPresetForEvent } from "@/lib/activity-guess";
import { cn } from "@/lib/utils";
import type { ActivityPresetItem, RunningActivityItem } from "@/types/activity";
import type { ActivityLinkItem, CalendarEventItem } from "@/types/calendar";

import { readErrorMessage } from "./response-error";
import { formatClock, formatSpan, RunningRow } from "./travel-activity-section";
import type { TouchedRange } from "./use-calendar-chunks";

const QUEUED_MESSAGE = "端末にためました。通信が戻ると同期します。";

type Data = {
  presets: ActivityPresetItem[];
  running: RunningActivityItem | null;
  records: ActivityLinkItem[];
};

/**
 * 予定の表示画面の「活動記録」カード（issue #2029・docs/spec.md §27）。
 *
 * この予定の記録を始める・止める・紐づいた記録を見る。予定との紐づけは停止した時点で
 * サーバーが作るため、下の帯やロック画面など、どこから止めても紐づく。
 * 終日の予定と中止・不参加の予定には開始ボタンを出さない（記録中の紐づけと一覧は出す）。
 */
export function EventActivitySection({
  event,
  timeZone,
  readOnly,
  onChanged,
  onOpenEvent,
}: {
  event: CalendarEventItem;
  timeZone: string;
  readOnly: boolean;
  /** 記録の予定や紐づけが変わったとき。変わった期間を取り直してもらう。 */
  onChanged: (touched: TouchedRange[] | null) => void;
  onOpenEvent: (eventId: string) => boolean;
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
    fetch(`/api/events/${encodeURIComponent(event.id)}/activity`)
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
  }, [event.id, readOnly, version]);

  const running = data?.running ?? null;
  const runningLink = useRunningLink(running?.startedAt ?? null, readOnly);
  const runningHere =
    running !== null &&
    runningLink.link?.kind === "event" &&
    runningLink.link.eventId === event.id;

  // 予定から渡された紐づけは取得範囲内なら最新の写し。読み込み前・オフラインはこれだけを出す。
  const known = (event.activityLinks ?? []).filter((item) => item.plannedEventId === event.id);
  const records = data
    ? data.records.map((record) => known.find((item) => item.id === record.id) ?? record)
    : known;

  const startable = !event.allDay && !(event.outcome ?? null);
  const presets = data?.presets ?? [];
  const matched = matchPresetForEvent(
    {
      id: event.id,
      title: event.title,
      start: event.start,
      end: event.end,
      workGenerated: event.workGenerated ?? false,
    },
    presets,
  );
  const preset =
    presets.find((item) => item.id === presetId) ??
    presets.find((item) => item.id === matched?.id) ??
    null;
  // 記録中なのに紐づけ先が分かるまでは、押し間違えないよう操作を止める
  const pending = running !== null && !runningLink.loaded;
  const disabled = readOnly || busy || pending || presets.length === 0;
  const linkable = running !== null && runningLink.loaded && !runningHere;

  if (!startable && records.length === 0 && !running) return null;

  const setLink = async (target: Parameters<typeof runningLink.save>[0]) => {
    if (await runningLink.save(target)) reload();
  };

  const start = async (item: ActivityPresetItem) => {
    setBusy(true);
    setMessage(null);
    const previous = running;
    try {
      const result = await submitActivityOp(
        {
          kind: "start",
          presetId: item.id,
          title: item.name,
          planned: { calendarId: event.calendarId, eventId: event.id, title: event.title },
        },
        running,
        false,
      );
      if (result.status === "error") {
        setMessage(result.message);
        return;
      }
      if (result.status === "queued") setMessage(QUEUED_MESSAGE);
      const startedAt = result.status === "done" ? result.running?.startedAt : undefined;
      setShellRunning({ title: item.name, startedAt: startedAt ?? new Date().toISOString() });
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

  const presetItems = (onSelect: (item: ActivityPresetItem) => void) => (
    <DropdownMenuContent align="end">
      {presets.map((item) => (
        <DropdownMenuItem key={item.id} onSelect={() => onSelect(item)}>
          {preset && <Check className={item.id === preset.id ? "" : "invisible"} aria-hidden />}
          {item.name}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  );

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
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
            onClick={() => onOpenEvent(record.recordEventId)}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">{record.recordTitle}</span>
              <span className="type-body-small text-on-surface-variant">
                {formatSpan(record, timeZone)}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 opacity-70" aria-hidden />
          </button>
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
            variant={startable ? "default" : "outline"}
            disabled={readOnly || busy || runningLink.busy}
            onClick={() =>
              void setLink({
                kind: "event",
                calendarId: event.calendarId,
                eventId: event.id,
                title: event.title,
              })
            }
          >
            <Link2 className="size-4" aria-hidden />
            <span className="truncate">記録中の「{running.title}」をこの予定に紐づける</span>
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
          <p className="type-body-small text-on-surface-variant">停止すると、この予定に紐づきます。</p>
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
      ) : !startable ? null : preset ? (
        <div className="flex gap-0.5">
          <Button
            variant={linkable || records.length > 0 ? "outline" : "default"}
            className="h-11 min-w-0 flex-1 rounded-r-xs"
            disabled={disabled}
            onClick={() => void start(preset)}
          >
            <Play className="size-4" aria-hidden />
            <span className="truncate">
              「{preset.name}」{records.length > 0 ? "をもう一度記録する" : "の記録を開始"}
            </span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant={linkable || records.length > 0 ? "outline" : "default"}
                className="h-11 w-12 rounded-l-xs"
                aria-label="記録する項目を選ぶ"
                disabled={disabled}
              >
                <ChevronDown className="size-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            {presetItems((item) => setPresetId(item.id))}
          </DropdownMenu>
        </div>
      ) : (
        // 予定名に当たる項目が無いときは推測で始めず、項目を選んだ時点で開始する
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant={linkable || records.length > 0 ? "outline" : "default"}
              className="h-11"
              disabled={disabled}
            >
              <Play className="size-4" aria-hidden />
              記録を開始
              <ChevronDown className="size-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          {presetItems((item) => void start(item))}
        </DropdownMenu>
      )}

      {runningLink.error && <p className="text-xs text-destructive">{runningLink.error}</p>}
      {startable && linkable && (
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
