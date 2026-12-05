import type { WorkGenerated } from "@prisma/client";

import { db } from "@/lib/db";
import { userMemoOfWorkTravel } from "@/lib/travel-note";
import { GENERATED_NOTE } from "@/lib/work-generated-note";
import { withWorkPlaceLinks } from "@/lib/work-place-link";
import {
  createWithReservation,
  isReservation,
  STALE_RESERVATION_MS,
  type ReserveOutcome,
  type ReserveStore,
} from "@/lib/work-sync/reserve";
import { writeWithMergedNote } from "@/lib/work-sync/note-write";
import { buildRouteLookup } from "@/lib/work-sync/route-modes";
import { decide, keepSnapshotLocation, type Snapshot } from "@/lib/work-sync/decide";
import {
  planWorkItems,
  type ExpectedItem,
  type MissingRoute,
  type RouteLookup,
} from "@/lib/work-sync/plan";
import { resolveGoogleAccountForCalendar, getNotionPlaceConnection } from "@/services/calendar/write-context";
import {
  createEvent,
  deleteEvent,
  getEvent,
  updateEvent,
  type EventWriteInput,
} from "@/services/google-calendar/events";
import { listPlaces, type PlaceItem } from "@/services/notion/places";
import {
  createTravel,
  deleteTravel,
  setTravelLink,
  TravelVersionChangedError,
  updateTravel,
} from "@/services/travel/plans";
import { isTravelMode } from "@/types/calendar";
import type { WorkRecordItem } from "@/types/work";

import type { WorkRecordOverride } from "@/lib/work-sync/plan";

import {
  deleteRecordOverride,
  getRecordOverride,
  loadPlaceDefaultRows,
  loadWorkPlaceLinks,
  loadTrains,
  placeDefaultsLookup,
  trainLookup,
} from "./config";
import { getWorkAutoSettings, resolveWorkCalendarId } from "./settings";

/**
 * 勤務記録から勤務予定（Google）・通勤/出張移動（TravelPlan）を同期する（docs/spec.md §46）。
 *
 * 触るのは `WorkGenerated` に控えのあるものだけ。手動で作った予定・移動には一切触れない。
 * 利用者が生成物を直接直した・消したときは手動扱いにし、以後は上書きも削除もしない。
 */

export type WorkSyncResult = {
  status: "synced" | "disabled";
  created: number;
  updated: number;
  deleted: number;
  /** 手動調整済みとして触らなかった数。 */
  manual: number;
  /** 既定の移動時間が未設定で作れなかった移動。設定へ誘導する。 */
  missingRoutes: MissingRoute[];
  /** 選ばれていたが見つからなかった電車の数（削除された等）。移動は所要時間の逆算で作る。 */
  missingTrains: number;
  errors: string[];
};

const emptyResult = (status: WorkSyncResult["status"]): WorkSyncResult => ({
  status,
  created: 0,
  updated: 0,
  deleted: 0,
  manual: 0,
  missingRoutes: [],
  missingTrains: 0,
  errors: [],
});

export { GENERATED_NOTE };

const iso = (date: Date) => date.toISOString();

function expectedSnapshot(item: ExpectedItem): Snapshot {
  return item.kind === "WORK"
    ? {
        start: iso(item.start),
        end: iso(item.end),
        title: item.title,
        location: item.location ?? "",
        description: item.description ?? "",
      }
    : {
        start: iso(item.start),
        end: iso(item.end),
        // 生の場所名の見出し。通勤経路の登録キー（WorkTrain・WorkRouteDefault）の取得元（issue #1704）。
        title: item.title,
        origin: item.origin,
        destination: item.destination,
        mode: item.mode ?? "PUBLIC_TRANSIT",
      };
}

function isGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /returned (404|410)\b/.test(message);
}

type CalendarTarget = Awaited<ReturnType<typeof resolveGoogleAccountForCalendar>>;

/** 生成物の現在の中身。消されていれば null。読めなければ例外。 */
async function readCurrent(userId: string, row: WorkGenerated): Promise<Snapshot | null> {
  if (row.kind === "WORK") {
    if (!row.googleCalendarId || !row.googleEventId) return null;
    const target = await resolveGoogleAccountForCalendar(userId, row.googleCalendarId);
    if (!target.ok) throw new Error("勤務予定の保存先カレンダーに書き込めません。");
    try {
      const event = await getEvent(target.account, row.googleCalendarId, row.googleEventId);
      if (event.status === "cancelled") return null;
      const start = event.start?.dateTime;
      const end = event.end?.dateTime;
      if (!start || !end) return null;
      return { start, end, title: event.summary ?? "", location: event.location ?? "",
        description: event.description ?? "",
      };
    } catch (error) {
      if (isGone(error)) return null;
      throw error;
    }
  }

  if (!row.travelPlanId) return null;
  const plan = await db.travelPlan.findFirst({ where: { id: row.travelPlanId, userId } });
  if (!plan) return null;
  return {
    start: iso(plan.departAt),
    end: iso(plan.arriveAt),
    // タイトルは利用者が直す対象ではなく控えの値を引き継ぐ（旧い控えは無く、次回同期で補う）。
    title: (row.snapshot as Snapshot | null)?.title,
    origin: plan.origin,
    destination: plan.destination,
    mode: plan.mode,
  };
}

function eventInput(item: ExpectedItem, timeZone: string, recordId: string): EventWriteInput {
  return {
    title: item.title,
    // 空文字で送ると場所を消す（送らないと前の場所が残る）。
    location: item.location ?? "",
    // 空文字で送るとメモを消す（勤務記録のメモを空にしたとき）。
    description: item.description ?? "",
    allDay: false,
    start: iso(item.start),
    end: iso(item.end),
    timeZone,
    privateProperties: { dayspanSource: "work", dayspanWorkRecord: recordId },
  };
}

/**
 * 生成した移動の今のメモと、同期自身がメモへ書いたことのある文（旧形式の電車の経路全文）。
 * 後者を利用者のメモと取り違えないために渡す（issue #1853）。
 */
async function readTravelNote(userId: string, travelPlanId: string) {
  const plan = await db.travelPlan.findFirst({
    where: { id: travelPlanId, userId },
    select: { note: true, updatedAt: true },
  });
  const note = plan?.note ?? null;
  // 固定文だけ・空なら電車の一覧を読むまでもない。
  const plain = !note || note === GENERATED_NOTE;
  const machineTexts = plain
    ? []
    : (await loadTrains(userId)).flatMap((train) => (train.note ? [train.note] : []));
  return { note, machineTexts, updatedAt: plan?.updatedAt ?? null };
}

/**
 * @param previousTitle 更新前の控えの見出し。区間（出発地→行き先）が変わる更新では、前の区間の
 *   経路の詳細を消す（電車から所要時間へ切り替わると前の勤務先の経路が残るため・issue #1834）。
 */
function travelInput(item: ExpectedItem, previousTitle?: string) {
  const sectionChanged = previousTitle !== undefined && previousTitle !== item.title;
  return {
    origin: item.origin!,
    destination: item.destination!,
    mode: item.mode ?? "PUBLIC_TRANSIT",
    departAt: iso(item.start),
    arriveAt: iso(item.end),
    // 電車の詳細があれば経路の詳細（専用項目）へ入れ、出どころをYahoo!乗換案内にする（issue #1465・#1701）。
    // メモには入れない。駅名間の経路表示・ここから再検索は経路の詳細から読む。電車が無い回は
    // 利用者が取り込んだ経路の詳細を消さないよう、項目ごと送らない。
    // メモは作成時だけ固定文を入れる。更新では利用者のメモを残して組み立て直す（issue #1853）。
    note: GENERATED_NOTE as string | undefined,
    ...(item.trainNote
      ? { routeDetail: item.trainNote }
      : sectionChanged
        ? { routeDetail: null }
        : {}),
    estimateSource: item.trainNote ? ("YAHOO" as const) : ("MANUAL" as const),
    returnLeg: item.kind === "RETURN",
  };
}

/** 移動の出発地・目的地へ場所データを入れるための場所DB。取得できなかったときは available が false。 */
export type SyncPlaces = { places: PlaceItem[]; available: boolean };

/**
 * 場所DBを読む。失敗は空配列に潰さず `available: false` で伝える
 * （空だと期待値が名前だけになり、住所付きに更新済みの移動が巻き戻るため）。
 */
export async function loadPlacesForSync(userId: string): Promise<SyncPlaces> {
  try {
    const connection = await getNotionPlaceConnection(userId);
    const [places, links] = await Promise.all([listPlaces(connection), loadWorkPlaceLinks(userId)]);
    // 勤務場所の名前が場所DBの名前と違っても、結び付けた場所の住所で引けるようにする（issue #1382）。
    return { places: withWorkPlaceLinks(places, links), available: true };
  } catch (error) {
    console.error("[dayspan] work sync places failed:", error instanceof Error ? error.message : error);
    return { places: [], available: false };
  }
}

async function reconcile(
  userId: string,
  workRecordId: string,
  expectedItems: ExpectedItem[],
  timeZone: string,
  result: WorkSyncResult,
  skipTravel = false,
  keepKinds: readonly string[] = [],
): Promise<void> {
  const placesUnavailable = skipTravel;
  // 電車が見つからない往路・復路（issue #1759）は、場所DBを読めなかった回と同じく生成物を触らない。
  const isSkipped = (kind: string) => (skipTravel && kind !== "WORK") || keepKinds.includes(kind);
  const rows = (await db.workGenerated.findMany({ where: { userId, workRecordId } })).filter(
    (row) => !isSkipped(row.kind),
  );
  expectedItems = expectedItems.filter((item) => !isSkipped(item.kind));
  // 区切り（issue #1155）の増減で後ろの seq がずれると、手動調整した予定が別の区切りと
  // 突き合わされうる。内容から安定したキーを作るより単純さを採った（docs/spec.md §46）。
  const rowByKey = new Map(rows.map((row) => [`${row.date}|${row.kind}|${row.seq}`, row]));
  const expectedByKey = new Map(
    expectedItems.map((item) => [`${item.date}|${item.kind}|${item.seq}`, item]),
  );
  const keys = new Set([...rowByKey.keys(), ...expectedByKey.keys()]);

  let calendarId: string | null | undefined;
  const workTarget = async (): Promise<{ calendarId: string; target: CalendarTarget }> => {
    calendarId ??= await resolveWorkCalendarId(userId);
    if (!calendarId) throw new Error("勤務予定を書き出せるカレンダーがありません。");
    return { calendarId, target: await resolveGoogleAccountForCalendar(userId, calendarId) };
  };

  // この回で新しく作った往路・復路（勤務予定へ紐づけるため。issue #1422）。
  const createdTravels: { travelPlanId: string; item: ExpectedItem }[] = [];
  // この回で削除した勤務予定のID。作り直されると旧IDに紐づいた移動が宙に浮くため付け替える。
  const deletedWorkEventIds = new Set<string>();

  for (const key of keys) {
    let row = rowByKey.get(key) ?? null;
    const item = expectedByKey.get(key) ?? null;
    try {
      if (row && isReservation(row)) {
        // 別の同期が外部へ書いている最中。触らない（残骸になった確保だけ片付けて作り直す）。
        if (Date.now() - row.createdAt.getTime() < STALE_RESERVATION_MS) continue;
        await db.workGenerated.deleteMany({ where: { id: row.id } });
        row = null;
      }
      const current = row && row.status === "ACTIVE" ? await readCurrent(userId, row) : null;
      let expected = item ? expectedSnapshot(item) : null;
      // 場所DBを読めなかった回は、勤務予定の場所を控えのまま保つ（住所付きの場所を名前だけへ
      // 巻き戻さないため。移動を触らないのと同じ理由・issue #1319）。
      if (expected && item?.kind === "WORK" && placesUnavailable && row) {
        expected = keepSnapshotLocation(expected, row.snapshot as Snapshot);
        item.location = expected.location;
      }
      let hasUserMemo = false;
      if (!expected && current && row && row.kind !== "WORK" && row.travelPlanId) {
        const { note, machineTexts } = await readTravelNote(userId, row.travelPlanId);
        hasUserMemo = userMemoOfWorkTravel(note, machineTexts) !== "";
      }
      const decision = decide(
        expected,
        row ? { status: row.status, snapshot: row.snapshot as Snapshot } : null,
        current,
        hasUserMemo,
      );

      switch (decision) {
        case "keep":
          if (row?.status === "MANUAL") result.manual += 1;
          break;
        case "markManual":
          await db.workGenerated.update({ where: { id: row!.id }, data: { status: "MANUAL" } });
          result.manual += 1;
          break;
        case "forget":
          await db.workGenerated.delete({ where: { id: row!.id } });
          result.manual += 1;
          break;
        case "create": {
          const data = {
            userId,
            workRecordId,
            date: item!.date,
            kind: item!.kind,
            seq: item!.seq,
            snapshot: expected as object,
          };
          // 先に枠（WorkGenerated）を確保し、確保できた側だけが外部へ書く（issue #1180）。
          const store: ReserveStore<WorkGenerated> = {
            reserve: async () => {
              try {
                return await db.workGenerated.create({ data });
              } catch (error) {
                if (typeof error === "object" && error && "code" in error && error.code === "P2002") {
                  return null;
                }
                throw error;
              }
            },
            release: async (id) => {
              await db.workGenerated.delete({ where: { id } });
            },
          };
          let outcome: ReserveOutcome;
          if (item!.kind === "WORK") {
            const { calendarId: calId, target } = await workTarget();
            if (!target.ok) throw new Error("勤務予定の保存先カレンダーに書き込めません。");
            outcome = await createWithReservation(
              store,
              async () => createEvent(target.account, calId, eventInput(item!, timeZone, workRecordId)),
              async (id, created) => {
                await db.workGenerated.update({
                  where: { id },
                  data: { googleCalendarId: calId, googleEventId: created.id },
                });
              },
              async (created) => {
                await deleteEvent(target.account, calId, created.id);
              },
            );
          } else {
            outcome = await createWithReservation(
              store,
              async () => createTravel(userId, travelInput(item!)),
              async (id, saved) => {
                await db.workGenerated.update({
                  where: { id },
                  data: { travelPlanId: saved.travels[0].id },
                });
                createdTravels.push({ travelPlanId: saved.travels[0].id, item: item! });
              },
              async (saved) => {
                await deleteTravel(userId, saved.travels[0].id);
              },
            );
          }
          if (outcome === "created") result.created += 1;
          break;
        }
        case "update": {
          if (item!.kind === "WORK") {
            const target = await resolveGoogleAccountForCalendar(userId, row!.googleCalendarId!);
            if (!target.ok) throw new Error("勤務予定の保存先カレンダーに書き込めません。");
            await updateEvent(
              target.account,
              row!.googleCalendarId!,
              row!.googleEventId!,
              eventInput(item!, timeZone, workRecordId),
            );
          } else {
            const input = travelInput(item!, (row!.snapshot as Snapshot | null)?.title);
            if (!isTravelMode(input.mode)) throw new Error("交通手段が正しくありません。");
            const travelPlanId = row!.travelPlanId!;
            // 読んだ後に足されたメモを古い内容で上書きしない（issue #1857）。
            await writeWithMergedNote({
              read: () => readTravelNote(userId, travelPlanId),
              write: async (note, updatedAt) => {
                try {
                  await updateTravel(userId, travelPlanId, { ...input, note }, { updatedAt });
                  return true;
                } catch (error) {
                  if (error instanceof TravelVersionChangedError) return false;
                  throw error;
                }
              },
            });
          }
          await db.workGenerated.update({
            where: { id: row!.id },
            data: { snapshot: expected as object },
          });
          result.updated += 1;
          break;
        }
        case "delete": {
          if (row!.kind === "WORK") {
            if (row!.googleEventId) deletedWorkEventIds.add(row!.googleEventId);
            const target = await resolveGoogleAccountForCalendar(userId, row!.googleCalendarId!);
            if (!target.ok) throw new Error("勤務予定の保存先カレンダーに書き込めません。");
            await deleteEvent(target.account, row!.googleCalendarId!, row!.googleEventId!).catch(
              (error: unknown) => {
                if (!isGone(error)) throw error;
              },
            );
          } else {
            await deleteTravel(userId, row!.travelPlanId!);
          }
          await db.workGenerated.delete({ where: { id: row!.id } });
          result.deleted += 1;
          break;
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[dayspan] work sync failed:", message);
      result.errors.push(message);
    }
  }

  if (deletedWorkEventIds.size > 0) {
    try {
      const travelRows = await db.workGenerated.findMany({
        where: { userId, workRecordId, kind: { not: "WORK" }, travelPlanId: { not: null } },
      });
      const stale = await db.travelPlan.findMany({
        where: {
          userId,
          id: { in: travelRows.map((r) => r.travelPlanId!) },
          linkedEventId: { in: [...deletedWorkEventIds] },
        },
        select: { id: true },
      });
      const staleIds = new Set(stale.map((plan) => plan.id));
      for (const row of travelRows) {
        const item = expectedByKey.get(`${row.date}|${row.kind}|${row.seq}`);
        if (item && staleIds.has(row.travelPlanId!)) {
          createdTravels.push({ travelPlanId: row.travelPlanId!, item });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[dayspan] work sync travel relink failed:", message);
      result.errors.push(message);
    }
  }

  await linkCreatedTravels(userId, workRecordId, createdTravels, expectedItems, result);
}

/**
 * 新しく作った往路を直後の勤務予定へ、復路を直前の勤務予定へ紐づける（issue #1422）。
 * 同じ日の勤務予定の時刻で決め、該当が無い（勤務予定の生成がオフ等）ときは何もしない。
 * 紐づけの失敗は移動の生成を巻き戻さず `errors` に載せる。
 */
async function linkCreatedTravels(
  userId: string,
  workRecordId: string,
  created: { travelPlanId: string; item: ExpectedItem }[],
  expectedItems: ExpectedItem[],
  result: WorkSyncResult,
): Promise<void> {
  if (created.length === 0) return;
  try {
    const workRows = await db.workGenerated.findMany({
      where: { userId, workRecordId, kind: "WORK", googleEventId: { not: null } },
    });
    const works = expectedItems
      .filter((item) => item.kind === "WORK")
      .flatMap((item) => {
        const row = workRows.find((r) => r.date === item.date && r.seq === item.seq);
        return row?.googleEventId && row.googleCalendarId
          ? [{ item, eventId: row.googleEventId, calendarId: row.googleCalendarId }]
          : [];
      });
    for (const { travelPlanId, item } of created) {
      const sameDay = works.filter((w) => w.item.date === item.date);
      const target =
        item.kind === "RETURN"
          ? sameDay
              .filter((w) => w.item.end.getTime() <= item.start.getTime())
              .sort((a, b) => b.item.end.getTime() - a.item.end.getTime())[0]
          : sameDay
              .filter((w) => w.item.start.getTime() >= item.end.getTime())
              .sort((a, b) => a.item.start.getTime() - b.item.start.getTime())[0];
      if (!target) continue;
      await setTravelLink(userId, travelPlanId, {
        eventId: target.eventId,
        calendarId: target.calendarId,
        event: null,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[dayspan] work sync travel link failed:", message);
    result.errors.push(message);
  }
}

async function loadRouteLookup(userId: string): Promise<RouteLookup> {
  const routes = await db.workRouteDefault.findMany({ where: { userId } });
  return buildRouteLookup(routes.map((route) => ({ ...route, updatedAt: route.updatedAt.getTime() })));
}

/**
 * 勤務記録1件ぶんを同期する。自動生成がオフなら何もしない。
 * 生成・更新・削除の失敗は握りつぶさず `errors` へ載せる（勤務記録の保存そのものは成功のまま）。
 */
export async function syncWorkRecord(
  userId: string,
  record: WorkRecordItem,
  preloaded?: SyncPlaces,
): Promise<WorkSyncResult> {
  const settings = await getWorkAutoSettings(userId);
  if (!settings.enabled) return emptyResult("disabled");

  const result = emptyResult("synced");
  try {
    const { places, available } = preloaded ?? (await loadPlacesForSync(userId));
    // 記録ごとの指定（入力画面で保存した値）を、勤務先の既定・共通設定より優先する。
    // 再同期でも同じ値を使うので、OFFにした予定を作り直さず、当日の時刻も既定で上書きしない。
    const [override, defaultRows, trains] = await Promise.all([
      getRecordOverride(userId, record.id),
      loadPlaceDefaultRows(userId),
      loadTrains(userId),
    ]);
    const plan = planWorkItems(record, settings, places, await loadRouteLookup(userId), {
      override,
      placeDefaults: placeDefaultsLookup(defaultRows),
      trains: trainLookup(trains),
    });
    result.missingRoutes = plan.missingRoutes;
    result.missingTrains = plan.missingTrains.length;
    await reconcile(userId, record.id, plan.items, settings.timeZone, result, !available, plan.keepKinds);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[dayspan] work sync failed:", message);
    result.errors.push(message);
  }
  return result;
}

/**
 * 勤務記録を消したとき、生成した勤務予定・移動を片付ける。自動生成がオフでも行う
 * （オンの間に作ったものが、記録を消しても残り続けないようにするため）。
 */
export async function removeWorkRecordGenerated(
  userId: string,
  workRecordId: string,
): Promise<WorkSyncResult> {
  const result = emptyResult("synced");
  const settings = await getWorkAutoSettings(userId);
  await reconcile(userId, workRecordId, [], settings.timeZone, result);
  // 生成物を片付けられたときだけ指定も消す（失敗したときは再試行で同じ指定を使えるよう残す）。
  if (result.errors.length === 0) await deleteRecordOverride(userId, workRecordId);
  return result;
}

/**
 * 保存前の確認。この指定で反映ONの項目に必要な時間が足りないとき、その項目を示す文面を返す。
 * 反映OFFの項目は問わない。足りない時間は推測しない（修正するか、反映OFFにしてもらう）。
 */
export async function validateOverrideForRecord(
  userId: string,
  record: WorkRecordItem,
  override: WorkRecordOverride,
): Promise<string | null> {
  const settings = await getWorkAutoSettings(userId);
  const { places } = await loadPlacesForSync(userId);
  const [defaultRows, trains] = await Promise.all([loadPlaceDefaultRows(userId), loadTrains(userId)]);
  const plan = planWorkItems(record, settings, places, await loadRouteLookup(userId), {
    override,
    placeDefaults: placeDefaultsLookup(defaultRows),
    trains: trainLookup(trains),
  });
  // 選んだ電車が見つからない（削除・差し替えされた）ときは保存を止めない。その往路・復路は
  // 作り直さず今の移動を残す（issue #1759。事後登録のチェックだけの保存が止まっていた）。
  // 時間帯の内訳（issue #1155）では、この画面に所要時間の欄が無く、1日に移動が複数ありうる。
  // どの組の既定の移動時間が無いのかを名指しして、設定で入れるか反映をオフにしてもらう。
  if (record.segments.length > 0 && plan.missingRoutes.length > 0) {
    const routes = plan.missingRoutes.map((route) =>
      route.origin === null ? "移動の出発地（設定の「移動」）" : `${route.origin} → ${route.destination}`,
    );
    return `${routes.join("・")} の既定の移動時間が未設定です。勤務画面の「勤務先の登録」で入れるか、往路・復路の反映をオフにしてください。`;
  }
  const parts: string[] = [];
  for (const route of plan.missingRoutes) {
    if (route.origin === null) {
      parts.push("移動の出発地が未設定です（設定の「移動」）");
    } else if (route.destination === settings.homeOrigin?.trim()) {
      parts.push("復路の所要時間が未設定です");
    } else {
      parts.push("往路の所要時間が未設定です");
    }
  }
  return parts.length > 0
    ? `${parts.join("・")}。所要時間を入力するか、その移動の反映をオフにしてください。`
    : null;
}
