import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, test } from "node:test";

/**
 * 実際の `stopRunningActivity`・`updateRunningActivityStart` を、DBとGoogleだけ差し替えて動かす（issue #1799）。
 * 停止が行を読んだあとに開始時刻の修正が割り込む順序は、中核の差し込みでは再現できないため。
 */
const STUBS: Record<string, string> = {
  "@/lib/db": "export const db = globalThis.__stub.db;",
  "@/services/activity/settings": "export const getActivityCalendarId = async () => 'cal'; export const listActivityCalendarIds = async () => ['cal'];",
  "@/services/morrow/activity-events": "export const notifyMorrowActivity = async () => {};",
  "@/services/activity/today-cache": "export const clearTodayEventsCache = () => {};",
  "@/services/calendar/activity-event-links":
    "export const linkRecordToTravel = async (userId, travelId, record) => { await globalThis.__stub.link(travelId, record); }; export const linkRecordToEvent = async (userId, planned, record) => { globalThis.__stub.eventLinks.push({ plannedEventId: planned.eventId, eventId: record.eventId }); };",
  "@/services/google-calendar/events":
    "export const createEvent = async (...args) => ({ id: 'ev' + globalThis.__stub.events.push(args[2]) });",
  "@/services/google-calendar/settings": "export const SETTING_ORDER = [];",
  "@/services/calendar/write-context":
    "export const resolveGoogleAccountForCalendar = async () => { await globalThis.__stub.interrupt(); return { ok: true, account: {} }; };",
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

type Row = {
  id: string;
  userId: string;
  title: string;
  calendarId: string;
  startedAt: Date;
  travelId?: string | null;
  plannedCalendarId?: string | null;
  plannedEventId?: string | null;
  plannedTitle?: string | null;
};
type Where = Partial<Row>;

let row: Row | null = null;
const matches = (where: Where) =>
  row !== null &&
  Object.entries(where).every(([key, value]) => {
    const current = row![key as keyof Row];
    return value instanceof Date ? (current as Date).getTime() === value.getTime() : current === value;
  });

const stub = {
  events: [] as { start: string }[],
  interrupt: async () => {},
  links: [] as { travelId: string; eventId: string }[],
  eventLinks: [] as { plannedEventId: string; eventId: string }[],
  linkError: false,
  link: async (travelId: string, record: { eventId: string }) => {
    if (stub.linkError) throw new Error("db down");
    stub.links.push({ travelId, eventId: record.eventId });
  },
  db: {
    uiSetting: { findUnique: async () => null },
    travelPlan: { findFirst: async () => ({ id: "t1" }) },
    runningActivity: {
      findUnique: async () => (row ? { ...row } : null),
      deleteMany: async ({ where }: { where: Where }) => {
        if (!matches(where)) return { count: 0 };
        row = null;
        return { count: 1 };
      },
      updateMany: async ({ where, data }: { where: Where; data: Where }) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(row!, data);
        return { count: 1 };
      },
    },
  },
};
(globalThis as unknown as { __stub: typeof stub }).__stub = stub;

const { ActivityRecordChangedError, stopRunningActivity, updateRunningActivityStart } = await import(
  "@/services/activity/running"
);

const { setRunningLink } = await import("@/services/activity/running-link");

const OLD = new Date("2026-11-29T09:00:00.000Z");
const FIXED = new Date("2026-11-29T08:30:00.000Z");
const END = new Date("2026-11-29T10:00:00.000Z");

beforeEach(() => {
  row = { id: "r1", userId: "u", title: "A", calendarId: "cal", startedAt: OLD };
  stub.events.length = 0;
  stub.links.length = 0;
  stub.eventLinks.length = 0;
  stub.linkError = false;
  // 停止が行を読んでから確保するまでの間に、開始時刻の修正を1回だけ割り込ませる
  let done = false;
  stub.interrupt = async () => {
    if (done) return;
    done = true;
    await updateRunningActivityStart("u", FIXED);
  };
});

test("前提のある停止の途中で開始時刻が直されたら、競合にして直した記録を残す", async () => {
  await assert.rejects(
    stopRunningActivity("u", END, { expected: { title: "A", startedAt: OLD } }),
    ActivityRecordChangedError,
  );
  assert.equal(row?.startedAt.getTime(), FIXED.getTime());
  assert.equal(stub.events.length, 0);
});

test("前提の無い停止の途中で開始時刻が直されたら、直した時刻の予定にする", async () => {
  const result = await stopRunningActivity("u", END);
  assert.equal(result.status, "saved");
  assert.deepEqual(stub.events.map((event) => event.start), [FIXED.toISOString()]);
  assert.equal(row, null);
});

test("他の停止が先に確保していたら、予定を作らない", async () => {
  stub.interrupt = async () => {
    row = null;
  };
  assert.equal((await stopRunningActivity("u", END)).status, "not_running");
  assert.equal(stub.events.length, 0);
});

test("移動から始めた記録は、できた予定をその移動へ紐づける", async () => {
  stub.interrupt = async () => {};
  row!.travelId = "t1";
  await stopRunningActivity("u", END);
  assert.deepEqual(stub.links, [{ travelId: "t1", eventId: "ev1" }]);
});

test("紐づけの保存に失敗しても、停止は成功する", async (t) => {
  t.mock.method(console, "error", () => {});
  stub.interrupt = async () => {};
  stub.linkError = true;
  row!.travelId = "t1";
  assert.equal((await stopRunningActivity("u", END)).status, "saved");
  assert.equal(row, null);
});

test("移動から始めた記録を予定へ付け替えて停止すると、予定だけに紐づく", async () => {
  stub.interrupt = async () => {};
  row!.travelId = "t1";
  await setRunningLink("u", OLD, { kind: "event", calendarId: "work", eventId: "plan1", title: "会議" });
  await stopRunningActivity("u", END);
  assert.deepEqual(stub.links, []);
  assert.deepEqual(stub.eventLinks, [{ plannedEventId: "plan1", eventId: "ev1" }]);
});

test("停止の途中で紐づけ先が変わったら、読み直して新しい相手に紐づける", async () => {
  let done = false;
  stub.interrupt = async () => {
    if (done) return;
    done = true;
    await setRunningLink("u", OLD, { kind: "travel", travelId: "t1" });
  };
  row!.travelId = null;
  row!.plannedEventId = null;
  await stopRunningActivity("u", END);
  assert.deepEqual(stub.links, [{ travelId: "t1", eventId: "ev1" }]);
});

test("別の記録に切り替わっていたら、紐づけない", async () => {
  await assert.rejects(setRunningLink("u", FIXED, null), ActivityRecordChangedError);
});
