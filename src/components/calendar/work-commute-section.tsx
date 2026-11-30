"use client";

import { useEffect, useState } from "react";

import { placeDisplayName } from "@/lib/place-text";
import { GENERATED_NOTE } from "@/lib/work-generated-note";
import { isCommuteRegistered, trainFromTravel, type CommuteRegistrations } from "@/lib/work-sync/train";
import { readYahooRouteStops } from "@/lib/yahoo-transit-route";
import type { TravelItem } from "@/types/calendar";

type Commute = { kind: "OUTBOUND" | "RETURN"; origin: string; destination: string };
type Loaded = { travelId: string; commute: Commute; registered: CommuteRegistrations };
type Result = { travelId: string; ok: boolean; text: string };

export type WorkCommuteAction =
  | { type: "register"; title: string; description: string; busy: boolean; error: string | null; run: () => void }
  | { type: "done"; text: string };

/**
 * 勤務に紐づく移動の「通勤経路に登録」（issue #1701）。移動の詳細の「移動の操作」に置き、
 * 登録済みなら何も返さない（issue #1809）。登録した直後は結果の文だけを返す。
 * 経路を「よく使う電車」へ、経路が無い（所要時間だけの）移動は既定の移動時間として登録する。
 * 登録先のキーは移動の文字列ではなく、勤務同期の控えから求めた生の場所名（`/api/travels/[id]/work-commute`）。
 * 自動生成の移動だけ（メモの印で絞り、他の移動では取得しない）。
 */
export function useWorkCommute(travel: TravelItem, timeZone: string): WorkCommuteAction | null {
  const generated = Boolean(travel.note?.includes(GENERATED_NOTE));
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!generated) return;
    let alive = true;
    fetch(`/api/travels/${travel.id}/work-commute`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { commute: Commute | null; registered?: CommuteRegistrations } | null) => {
        if (alive && body?.commute && body.registered) {
          setLoaded({ travelId: travel.id, commute: body.commute, registered: body.registered });
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [generated, travel.id]);

  if (!generated || loaded?.travelId !== travel.id) return null;

  const own = result?.travelId === travel.id ? result : null;
  if (own?.ok) return { type: "done", text: own.text };

  const { commute, registered } = loaded;
  if (isCommuteRegistered(travel, registered, timeZone)) return null;

  const detail = travel.routeDetail || travel.note || "";
  const hasRoute = readYahooRouteStops(detail).length > 0;
  const minutes = Math.round((new Date(travel.end).getTime() - new Date(travel.start).getTime()) / 60_000);
  const leg = commute.kind === "OUTBOUND" ? "往路" : "復路";
  const pair = `${placeDisplayName(commute.origin)} → ${placeDisplayName(commute.destination)}`;

  const register = async () => {
    setBusy(true);
    setResult(null);
    try {
      let response: Response;
      if (hasRoute) {
        const train = trainFromTravel(travel, commute, timeZone);
        if (!train) throw new Error("所要時間を読めませんでした。");
        response = await fetch("/api/settings/work-trains", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...train, keepOtherDays: { travelId: travel.id } }),
        });
      } else {
        response = await fetch("/api/settings/work-routes", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            origin: commute.origin,
            destination: commute.destination,
            mode: travel.mode,
            minutes,
            keepOtherDays: { travelId: travel.id },
          }),
        });
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? "登録できませんでした。");
      }
      setResult({
        travelId: travel.id,
        ok: true,
        text: hasRoute
          ? "よく使う電車へ登録しました（勤務 ▸ 場所の設定）。勤務の入力で選ぶと、この時刻で移動を作ります。他の日の既に作った移動は変更していません。"
          : "既定の移動時間として登録しました。他の日の既に作った移動は変更していません。",
      });
    } catch (error) {
      setResult({
        travelId: travel.id,
        ok: false,
        text: error instanceof Error ? error.message : "登録できませんでした。",
      });
    } finally {
      setBusy(false);
    }
  };

  return {
    type: "register",
    title: hasRoute ? `通勤経路に登録（${leg}）` : `所要時間${minutes}分を既定に登録（${leg}）`,
    description: hasRoute ? `この経路を、${pair} の「よく使う電車」にする` : `${pair} の既定の移動時間にする`,
    busy,
    error: own ? own.text : null,
    run: () => void register(),
  };
}
