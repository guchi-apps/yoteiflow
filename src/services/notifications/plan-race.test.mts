import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, test } from "node:test";

/**
 * 実際の `planUserNotifications`・`runTick` を、DBと外部取得だけ差し替えて動かす（issue #1948）。
 * 取得の途中に `plannedAt` の消去が割り込む順序は、純粋関数の切り出しでは再現できないため。
 */
const STUBS: Record<string, string> = {
  "@/lib/db": "export const db = globalThis.__stub.db;",
  "@/lib/all-day-notify": "export const allDayNotifyBase = () => new Date(NaN);",
  "@/components/calendar/item-layout":
    "export const createCalendarDateUtils = () => ({ todayKey: () => '2026-12-10', itemDateKey: (v) => v.slice(0, 10), formatTime: () => '' });",
  "@/components/calendar/datetime-fields": "export const localInputToIso = (v) => v;",
  "@/lib/event-notification":
    "export const eventLeadAnnouncement = () => ''; export const resolveEventLeadMinutes = () => [];",
  "@/lib/access/user-access": "export const isUserIdAllowed = async () => true;",
  "@/services/calendar/event-notification-settings":
    "export const listEventNotificationSettings = async () => []; export const toEventNotificationOverride = () => null;",
  "@/services/notifications/plan-travels": "export const planTravelDrafts = () => [];",
  "@/lib/activity-guess":
    "export const GUESS_NOTIFY_MAX_AFTER_ARRIVAL_MINUTES = 50; export const planGuessNotifications = () => [];",
  "@/services/activity/guess": "export const toGuessEvents = async () => [];",
  "@/services/activity/settings": "export const listActivityCalendarIds = async () => [];",
  "@/services/calendar/load":
    "export const loadGoogleEvents = async () => { await globalThis.__stub.fetchEvents(); return { items: [], errors: [] }; };",
  "@/services/calendar/write-context": "export const getNotionConnection = async () => null;",
  "@/services/notifications/badge": "export const countDueTasks = () => 0; export const countShopping = async () => 0;",
  "@/services/notifications/settings":
    "export const getNotificationSettings = async () => ({ eventEnabled: true, taskEnabled: false, taskDigestTime: '09:00' });",
  "@/services/notion/client": "export const createNotionClient = () => ({});",
  "@/services/notion/tasks": "export const listAllTasks = async () => [];",
  "@/lib/push-configured": "export const isAnyPushConfigured = () => true;",
  "@/services/notifications/work-apply-mail":
    "export const isWorkApplyMailConfigured = () => false; export const runWorkApplyMail = async () => {};",
  "@/services/notifications/dispatch":
    "export const dispatchDueNotifications = async () => { globalThis.__stub.dispatched += 1; };",
};
register(
  `data:text/javascript,${encodeURIComponent(`
    const STUBS = ${JSON.stringify(STUBS)};
    export function resolve(specifier, context, nextResolve) {
      if (specifier in STUBS) {
        return { url: "data:text/javascript," + encodeURIComponent(STUBS[specifier]), format: "module", shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }
  `)}`,
);

let plannedAt: Date | null = null;

const stub = {
  dispatched: 0,
  fetched: 0,
  fetchEvents: async () => {},
  db: {
    pushSubscription: { findMany: async () => [{ userId: "u1" }] },
    apnsDevice: { findMany: async () => [] },
    uiSetting: { findUnique: async () => null },
    travelPlan: { findMany: async () => [] },
    notificationSetting: {
      findMany: async () => [{ userId: "u1", eventEnabled: true, taskEnabled: false, plannedAt }],
      upsert: async ({ update }: { update: { plannedAt: Date } }) => {
        plannedAt = update.plannedAt;
      },
    },
    notificationJob: {
      deleteMany: async () => ({ count: 0 }),
      findMany: async () => [],
    },
  },
};
(globalThis as unknown as { __stub: typeof stub }).__stub = stub;

const { listUsersToPlan, planUserNotifications } = await import("@/services/notifications/plan");
const { runTick } = await import("@/services/notifications/scheduler");

const NOW = new Date("2026-12-10T00:00:00.000Z");
const NEXT_TICK = new Date(NOW.getTime() + 60_000);

beforeEach(() => {
  plannedAt = null;
  stub.dispatched = 0;
  stub.fetched = 0;
  stub.fetchEvents = async () => {
    stub.fetched += 1;
  };
});

for (const [label, before] of [
  ["前回の印がある", new Date("2026-12-09T00:00:00.000Z")],
  ["開始時点で印が消えている", null],
] as const) {
  test(`作成中に印が消されたら、次のtickで作り直す（${label}）`, async () => {
    plannedAt = before;
    stub.fetchEvents = async () => {
      plannedAt = null;
    };

    await planUserNotifications("u1", NOW);

    assert.equal(plannedAt, null);
    assert.deepEqual(await listUsersToPlan(NEXT_TICK), ["u1"]);
  });
}

test("割り込みが無ければ、次のtickでは作り直さない", async () => {
  await planUserNotifications("u1", NOW);

  assert.deepEqual(await listUsersToPlan(NEXT_TICK), []);
});

test("取得が失敗しても、毎分は取り直さない", async () => {
  stub.fetchEvents = async () => {
    throw new Error("google down");
  };

  await assert.rejects(planUserNotifications("u1", NOW));

  assert.deepEqual(await listUsersToPlan(NEXT_TICK), []);
});

test("作成が長引いている間のtickは、送信だけ行い作成を重ねない", async () => {
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = () => {};
  const fetching = new Promise<void>((resolve) => {
    started = resolve;
  });
  stub.fetchEvents = async () => {
    stub.fetched += 1;
    // 止めるのは1回目だけ。重ねて走ってしまう実装でも、テストが固まらず失敗で終わるように。
    if (stub.fetched > 1) return;
    started();
    await blocked;
  };

  const first = runTick(NOW);
  await fetching;
  plannedAt = null;
  await runTick(NEXT_TICK);

  assert.equal(stub.fetched, 1);
  assert.equal(stub.dispatched, 2);

  release();
  await first;
  await runTick(NEXT_TICK);

  assert.equal(stub.fetched, 2);
});
