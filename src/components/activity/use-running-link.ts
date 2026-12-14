"use client";

import { useCallback, useEffect, useState } from "react";

import { readErrorMessage } from "@/components/calendar/response-error";
import type { RunningLink, RunningLinkTarget } from "@/types/activity";

/** 紐づけ先を保存したときに window へ流すイベント。紐づけ先を元にした表示が取り直す（issue #1990）。 */
export const RUNNING_LINK_CHANGED = "yoteiflow:running-link-changed";

/**
 * 記録中の1件の紐づけ先を読み書きする（issue #1839）。
 * `startedAt` が null（記録していない）・`disabled`（オフライン）の間は何も読まない。
 */
export function useRunningLink(startedAt: string | null, disabled: boolean) {
  const [state, setState] = useState<{ startedAt: string; link: RunningLink | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!startedAt || disabled) return;
    let cancelled = false;
    fetch("/api/activities/running/link")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const { link } = (await response.json()) as { link: RunningLink | null };
        if (!cancelled) setState({ startedAt, link });
      })
      .catch(() => {
        if (!cancelled) setError("紐づけ先を読み込めませんでした。");
      });
    return () => {
      cancelled = true;
    };
  }, [startedAt, disabled]);

  /** 紐づける（null で外す）。保存できたら true。 */
  const save = useCallback(
    async (target: RunningLinkTarget | null, expectedStartedAt = startedAt): Promise<boolean> => {
      if (!expectedStartedAt) return false;
      setBusy(true);
      setError(null);
      try {
        const response = await fetch("/api/activities/running/link", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedStartedAt, target }),
        });
        if (!response.ok) {
          setError(await readErrorMessage(response, "紐づけを保存できませんでした。"));
          return false;
        }
        const { link } = (await response.json()) as { link: RunningLink | null };
        setState({ startedAt: expectedStartedAt, link });
        window.dispatchEvent(new Event(RUNNING_LINK_CHANGED));
        return true;
      } catch {
        setError("通信できませんでした。");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [startedAt],
  );

  // 別の記録へ切り替わった直後は、前の記録の紐づけ先を出さない
  const loaded = state !== null && state.startedAt === startedAt;
  return { link: loaded ? state.link : null, loaded, busy, error, save };
}
