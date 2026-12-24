"use client";

import { TrainFront, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useOffline } from "next/offline";
import { useCallback, useEffect, useState } from "react";

import { RUNNING_LINK_CHANGED } from "@/components/activity/use-running-link";
import { readErrorMessage } from "@/components/calendar/response-error";
import { ResearchSheet } from "@/components/calendar/travel-note";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PlaceItem } from "@/services/notion/places";
import type { DepartureTrainDto } from "@/types/departure-train";

const STORAGE_KEY = "dayspan_departure_train_dismissed";

/** 「閉じる」はこの端末にだけ覚える。記録を始め直すか移動が変わると別のキーになる。 */
function readDismissed(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeDismissed(keys: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys.slice(-20)));
  } catch {
    // 保存できない端末では、開き直すとまた出る
  }
}

/**
 * 家を出た時刻（移動の記録の開始）から、乗る電車の変更を勧めるカード（issue #1990・docs/spec.md §29）。
 * 押すまで何も書き換えない。
 */
export function DepartureTrainCard({
  runningKey,
  travelId,
  places = [],
  onApplied,
}: {
  /** 記録中の項目と開始時刻。変わったら取り直す */
  runningKey: string;
  /** 指定すると、この移動への提案だけを出す（移動の表示画面） */
  travelId?: string;
  places?: PlaceItem[];
  /** 移動を差し替えたあと。変わった前後の期間を渡す */
  onApplied?: (touched: { start: string; end: string }[]) => void;
}) {
  const router = useRouter();
  const offline = useOffline();
  const [data, setData] = useState<{
    runningKey: string;
    timeZone: string;
    suggestion: DepartureTrainDto | null;
  } | null>(null);
  const [dismissed, setDismissed] = useState<string[]>(() => readDismissed());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  // シートを開いている間・送信中は、期限や取り直しでカードごと外さない（開いたまま外すと操作不能になりうる）
  const [held, setHeld] = useState<DepartureTrainDto | null>(null);
  const [expiredAt, setExpiredAt] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const reload = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    fetch("/api/travels/departure-train")
      .then(async (response) => {
        if (!response.ok) return;
        const next = (await response.json()) as { timeZone: string; suggestion: DepartureTrainDto | null };
        if (!cancelled) setData({ runningKey, ...next });
      })
      // 提案が取れなくても記録はできる
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [runningKey, offline, version]);

  // 共有や別の画面で移動を直して戻ってきたら取り直す
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(RUNNING_LINK_CHANGED, reload);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(RUNNING_LINK_CHANGED, reload);
    };
  }, [reload]);

  const fetched = data?.runningKey === runningKey ? data.suggestion : null;
  const expiresAt = fetched?.expiresAt ?? null;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(
      () => setExpiredAt(expiresAt),
      Math.max(0, new Date(expiresAt).getTime() - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const suggestion = held ?? (fetched && fetched.expiresAt !== expiredAt ? fetched : null);
  if (!data || !suggestion || (offline && !held)) return null;
  if (travelId && suggestion.travel.id !== travelId) return null;
  if (dismissed.includes(suggestion.key)) return null;

  const { timeZone } = data;
  const clock = (iso: string) => formatClock(iso, timeZone);
  const { planned, candidate, originStation, destinationStation } = suggestion;
  const late = suggestion.status === "late";
  const delay = candidate
    ? Math.round((new Date(candidate.arrive).getTime() - new Date(planned.arrive).getTime()) / 60_000)
    : 0;

  const dismiss = () => {
    const next = [...dismissed, suggestion.key];
    setDismissed(next);
    writeDismissed(next);
  };

  const apply = async () => {
    if (!candidate) return;
    setBusy(true);
    setHeld(suggestion);
    setMessage(null);
    try {
      const response = await fetch("/api/travels/departure-train", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ travelId: suggestion.travel.id, trainId: candidate.trainId }),
      });
      if (!response.ok) {
        setMessage(await readErrorMessage(response, "移動を変更できませんでした。"));
        reload();
        return;
      }
      const result = (await response.json()) as {
        previous: { start: string; end: string };
        travel: { start: string; end: string };
      };
      onApplied?.([
        { start: result.previous.start, end: result.previous.end },
        { start: result.travel.start, end: result.travel.end },
      ]);
      router.refresh();
      reload();
    } catch {
      setMessage("通信できませんでした。");
    } finally {
      setBusy(false);
      setHeld(null);
    }
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border-2 border-primary bg-surface-container-lowest p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 type-body-small text-on-surface-variant">
          <TrainFront className="size-4" aria-hidden />
          電車の提案
        </span>
        <Button variant="ghost" size="icon-sm" aria-label="この提案を閉じる" onClick={dismiss}>
          <X className="size-4" />
        </Button>
      </div>
      <p
        className={cn(
          "rounded-md px-2.5 py-2 font-medium",
          late ? "bg-error-container text-on-error-container" : "bg-primary-container text-on-primary-container",
        )}
      >
        {late
          ? `${clock(planned.depart)}の電車に間に合いません`
          : "早く出たので、前の電車に乗れます"}
      </p>
      {candidate && (
        <>
          <TrainRow
            depart={clock(planned.depart)}
            detail={`${originStation} → ${destinationStation}（${clock(planned.arrive)}着）`}
            old
          />
          <TrainRow
            depart={clock(candidate.depart)}
            detail={`${candidate.label}（${clock(candidate.arrive)}着${
              delay > 0 ? `、${delay}分遅くなります` : ""
            }）`}
          />
        </>
      )}
      <p className="type-body-small text-on-surface-variant">
        {clock(suggestion.leftAt)}出発
        {suggestion.walkMinutes > 0 ? `＋駅まで徒歩${suggestion.walkMinutes}分` : "（徒歩は0分）"}
        で計算。
        {candidate ? "登録済みの電車から選んでいます。" : "登録済みの電車に候補がありません。"}
      </p>
      {candidate && (
        <Button className="h-11" disabled={busy} onClick={() => void apply()}>
          この電車に変更
        </Button>
      )}
      <Button
        variant={candidate ? "outline" : "default"}
        className="h-11"
        disabled={busy}
        onClick={() => {
          setHeld(suggestion);
          setSearching(true);
        }}
      >
        Yahoo!で調べ直す
      </Button>
      {message && <p className="text-xs text-destructive">{message}</p>}

      {searching && (
        <ResearchSheet
          stop={{
            lineIndex: 0,
            station: originStation,
            departTime: clock(suggestion.readyAt),
            dayOffset: 0,
            arriveTime: null,
            arriveDayOffset: 0,
            isOrigin: true,
          }}
          startIso={suggestion.readyAt}
          originalIso={planned.depart}
          timeZone={timeZone}
          destination={suggestion.travel.destination}
          places={places}
          travel={suggestion.travel}
          noteText={suggestion.travel.routeDetail ?? suggestion.travel.note ?? ""}
          onClose={() => {
            setSearching(false);
            setHeld(null);
          }}
        />
      )}
    </div>
  );
}

function TrainRow({ depart, detail, old }: { depart: string; detail: string; old?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-baseline gap-3 rounded-md px-2.5 py-1",
        old ? "text-on-surface-variant" : "bg-secondary-container/60 text-on-secondary-container",
      )}
    >
      <span className={cn("type-title-large tabular-nums", old && "line-through")}>{depart}</span>
      <span className="min-w-0 break-words">{detail}</span>
    </div>
  );
}

function formatClock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}
