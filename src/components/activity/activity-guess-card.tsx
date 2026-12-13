"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { isoToLocalInput } from "@/components/calendar/datetime-fields";
import { ACTIVITY_ICONS, resolveActivityIcon } from "@/lib/activity-icons";
import type { ActivityGuess } from "@/lib/activity-guess";
import type { ActivityPresetItem } from "@/types/activity";

/** 「違う」を押した推測の鍵。端末ごとに覚える（推測は外れても害が無く、サーバーに持つほどではない）。 */
const DISMISSED_STORAGE_KEY = "dayspan_activity_guess_dismissed";
const DISMISSED_LIMIT = 50;

function readDismissed(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISSED_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeDismissed(keys: string[]): void {
  try {
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(keys.slice(-DISMISSED_LIMIT)));
  } catch {
    // 覚えられなくても、次に開いたときにもう一度出るだけ
  }
}

/** 推測を取る。取れなかったときは undefined（推測が無い null と分ける）。 */
async function fetchGuess(): Promise<ActivityGuess | null | undefined> {
  try {
    const response = await fetch("/api/activities/guess", { cache: "no-store" });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { guess: ActivityGuess | null };
    return body.guess;
  } catch {
    return undefined;
  }
}

/**
 * 推測を取りにいく（issue #1983）。記録画面を開いたとき・記録が変わったとき・画面が再び見えたときに取る。
 * オフラインでは取らない（推測にはGoogleの予定が要る）。
 */
export function useActivityGuess(runningKey: string, offline: boolean) {
  // 取った推測は、取ったときの記録と組で持つ。記録が変わった直後に、前の記録に対する推測を出さない。
  const [state, setState] = useState<{ runningKey: string; guess: ActivityGuess | null }>({
    runningKey: "",
    guess: null,
  });
  // 推測は描画のあとに取るため、最初の描画では常に何も出ない。読むのは初期化の1回だけでよい。
  const [dismissed, setDismissed] = useState<string[]>(() => readDismissed());
  const requestRef = useRef(0);

  const load = useCallback(() => {
    if (offline) return;
    const id = ++requestRef.current;
    void fetchGuess().then((guess) => {
      // 取れなければ前の推測のままにする（推測が無くても記録はできる）
      if (guess !== undefined && id === requestRef.current) setState({ runningKey, guess });
    });
  }, [offline, runningKey]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const dismiss = (key: string) => {
    const next = [...dismissed.filter((item) => item !== key), key];
    setDismissed(next);
    writeDismissed(next);
  };

  const guess = state.runningKey === runningKey ? state.guess : null;
  const visible = guess && !dismissed.includes(guess.key) ? guess : null;
  return { guess: visible, dismiss, reload: load };
}

/**
 * 「今は◯◯中ですか？」のカード（issue #1983）。押すと推測の根拠の時刻から記録を始める・切り替える。
 */
export function ActivityGuessCard({
  guess,
  preset,
  timeZone,
  disabled,
  onAccept,
  onDismiss,
}: {
  guess: ActivityGuess;
  preset: ActivityPresetItem | null;
  timeZone: string;
  disabled: boolean;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  const iconKey = resolveActivityIcon(guess.title, preset?.icon ?? null);
  const Icon = iconKey ? ACTIVITY_ICONS[iconKey] : Sparkles;
  const time = isoToLocalInput(guess.startAt, timeZone).slice(11, 16).replace(/^0/, "");

  return (
    <section
      aria-label="今の活動の推測"
      className="flex flex-col gap-3 rounded-xl bg-primary-container p-4 text-on-primary-container"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-container-lowest text-primary">
          <Icon aria-hidden className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="type-title-medium font-bold">今は「{guess.title}」中ですか？</p>
          <p className="type-body-small opacity-85">{guess.reason}</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button className="min-w-0 flex-1 sm:flex-none" disabled={disabled} onClick={onAccept}>
          <span className="truncate">
            {guess.title}
            {guess.switching ? "に切り替える" : "を始める"}（{time}から）
          </span>
        </Button>
        <Button variant="ghost" className="shrink-0" disabled={disabled} onClick={onDismiss}>
          違う
        </Button>
      </div>
    </section>
  );
}
