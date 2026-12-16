import type { TravelPlan } from "@prisma/client";

import { db } from "@/lib/db";
import {
  applyDepartureTrain,
  departurePickRange,
  pickDepartureTravel,
  suggestDepartureTrain,
  type DepartureRunning,
  type DepartureSuggestion,
} from "@/lib/departure-train";
import { isTravelRunning } from "@/lib/activity-guess";
import { parseCommuteTitle } from "@/lib/work-sync/freeze";
import type { WorkTrainItem } from "@/lib/work-sync/plan";
import { readYahooRouteEndpoints } from "@/lib/yahoo-transit-route";
import { getRunningActivity } from "@/services/activity/running";
import { getTimeZone, toTravelItem, updateTravel } from "@/services/travel/plans";
import type { DepartureTrainDto } from "@/types/departure-train";

/**
 * 記録中の「移動」に対する電車の変更提案と、その適用（issue #1990）。判定は `lib/departure-train.ts`。
 */

type Loaded = {
  running: DepartureRunning;
  travel: TravelPlan;
  trains: WorkTrainItem[];
  suggestion: DepartureSuggestion;
};

async function loadSuggestion(userId: string, timeZone: string): Promise<Loaded | null> {
  const running = await getRunningActivity(userId);
  if (!running) return null;
  const current = { title: running.title, startedAt: running.startedAt, travelId: running.travelId ?? null };
  if (!isTravelRunning(current)) return null;

  const range = departurePickRange(new Date(current.startedAt));
  const rows = await db.travelPlan.findMany({
    where: current.travelId
      ? { userId, id: current.travelId }
      : { userId, mode: "PUBLIC_TRANSIT", departAt: { gte: range.from, lte: range.to } },
  });
  const picked = pickDepartureTravel(
    current,
    rows.map((row) => ({ ...row, departAt: row.departAt.toISOString(), arriveAt: row.arriveAt.toISOString() })),
  );
  const travel = rows.find((row) => row.id === picked?.id);
  if (!picked || !travel) return null;

  // 「よく使う電車」は生の場所名で登録されるため、勤務から自動生成した移動だけ控えの見出しから引く
  const generated = await db.workGenerated.findFirst({
    where: { userId, travelPlanId: travel.id, kind: { in: ["OUTBOUND", "RETURN"] } },
    select: { kind: true, snapshot: true },
  });
  const pair = parseCommuteTitle((generated?.snapshot as { title?: unknown } | null)?.title);
  const trains: WorkTrainItem[] = pair ? await db.workTrain.findMany({ where: { userId, ...pair } }) : [];

  const suggestion = suggestDepartureTrain({
    running: current,
    travel: picked,
    trains,
    fallbackWalk: await readWalkMinutes(userId, generated?.kind ?? null, pair),
    timeZone,
    now: Date.now(),
  });
  return suggestion ? { running: current, travel, trains, suggestion } : null;
}

/** 出発地側の徒歩。勤務先別の値（往路は自宅側・復路は勤務先側）が無ければ設定 ▸ 移動の共通値。 */
async function readWalkMinutes(
  userId: string,
  kind: string | null,
  pair: { origin: string; destination: string } | null,
): Promise<number> {
  if (kind && pair) {
    const outbound = kind === "OUTBOUND";
    const rows = await db.workPlaceDefault.findMany({
      where: { userId, key: outbound ? pair.destination : pair.origin },
      orderBy: { isTrip: "asc" },
      select: { walkHomeMinutes: true, walkPlaceMinutes: true },
    });
    const own = rows
      .map((row) => (outbound ? row.walkHomeMinutes : row.walkPlaceMinutes))
      .find((value) => value !== null);
    if (own !== undefined && own !== null) return own;
  }
  const setting = await db.uiSetting.findUnique({
    where: { userId },
    select: { travelWalkBeforeMinutes: true },
  });
  return setting?.travelWalkBeforeMinutes ?? 0;
}

function toDto({ running, travel, suggestion }: Loaded): DepartureTrainDto {
  const iso = (value: number) => new Date(value).toISOString();
  const stations = readYahooRouteEndpoints(travel.routeDetail || travel.note || "");
  const { candidate } = suggestion;
  return {
    key: `${travel.id}:${running.startedAt}`,
    travel: toTravelItem(travel),
    status: suggestion.status,
    leftAt: running.startedAt,
    expiresAt: iso(suggestion.expiresAt),
    readyAt: iso(suggestion.ready),
    walkMinutes: suggestion.walkMinutes,
    originStation: stations.origin ?? travel.origin,
    destinationStation: stations.destination ?? travel.destination,
    planned: { depart: iso(suggestion.planned.depart), arrive: iso(suggestion.planned.arrive) },
    candidate: candidate
      ? {
          trainId: candidate.train.id,
          label: candidate.train.label,
          depart: iso(candidate.depart),
          arrive: iso(candidate.arrive),
        }
      : null,
  };
}

export async function getDepartureTrain(
  userId: string,
): Promise<{ timeZone: string; suggestion: DepartureTrainDto | null }> {
  const timeZone = await getTimeZone(userId);
  const loaded = await loadSuggestion(userId, timeZone);
  return { timeZone, suggestion: loaded ? toDto(loaded) : null };
}

/**
 * 提案した電車へ移動を差し替える。画面が見せた組（移動と電車）がいまの提案と違えば null（書かない）。
 * 読んだ後に移動が書き換わっていたら `TravelVersionChangedError`。
 */
export async function applyDepartureSuggestion(
  userId: string,
  target: { travelId: string; trainId: string },
) {
  const loaded = await loadSuggestion(userId, await getTimeZone(userId));
  const candidate = loaded?.suggestion.candidate;
  if (!loaded || !candidate) return null;
  const { travel, suggestion } = loaded;
  if (travel.id !== target.travelId || candidate.train.id !== target.trainId) return null;

  const current = toTravelItem(travel);
  const next = applyDepartureTrain(
    { ...travel, departAt: current.start, arriveAt: current.end },
    suggestion.planned,
    candidate,
  );
  const result = await updateTravel(
    userId,
    travel.id,
    {
      ...next,
      via: current.via,
      mode: "PUBLIC_TRANSIT",
      estimateSource: next.routeDetail ? "YAHOO" : "MANUAL",
    },
    { updatedAt: travel.updatedAt },
  );
  return result ? { previous: current, travel: result.travels[0] } : null;
}
