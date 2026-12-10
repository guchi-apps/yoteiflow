import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, test } from "node:test";

/**
 * 記録中の行を読んだ直後に記録が切り替わっても、項目名と経路が同じ記録のものになることを確かめる
 * （issue #1968）。DBとAPNsだけ差し替えて、実際の `notify.ts` を動かす。
 */
const STUBS: Record<string, string> = {
  "@/lib/db": "export const db = globalThis.__stub.db;",
  "@/lib/apns/config": "export const isApnsConfigured = () => true;",
  "@/lib/apns/send":
    "export const isApnsEnvironment = () => true; export const sendLiveActivity = async (target, payload) => { globalThis.__stub.sent.push(payload); return { status: 'sent' }; };",
  "@/services/activity/running":
    "export const getRunningActivity = async () => globalThis.__stub.readRunning();",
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

type Running = { title: string; calendarId: string; startedAt: string; travelId: string | null };

const record = (title: string, travelId: string | null): Running => ({
  title,
  calendarId: "cal",
  startedAt: "2026-12-10T00:00:00.000Z",
  travelId,
});

const route = (from: string, to: string) =>
  [`${from}⇒${to}`, "2026年12月10日(木)", "09:10⇒09:40", "------------", `■${from}`, "↓ 09:10〜09:40", `■${to}`].join("\n");

let current: Running | null = null;
let next: Running | null = null;

/** 読んだ直後に次の記録へ切り替わる。 */
const readRunning = async () => {
  const snapshot = current;
  current = next;
  return snapshot;
};

const stub = {
  sent: [] as { aps: { "content-state": { title: string; transit?: { rides: { from: string }[] } } } }[],
  readRunning,
  db: {
    liveActivityToken: {
      findMany: async () => [{ id: "k1", token: "aa", environment: "sandbox" }],
      deleteMany: async () => ({ count: 0 }),
    },
    runningActivity: { findUnique: readRunning },
    travelPlan: {
      findFirst: async ({ where }: { where: { id: string } }) => ({
        routeDetail: where.id === "t1" ? route("大阪", "門真市") : route("京都", "高槻"),
        note: null,
        departAt: new Date("2026-12-10T00:10:00.000Z"),
      }),
    },
    uiSetting: { findUnique: async () => ({ timeZone: "Asia/Tokyo" }) },
  },
};
(globalThis as unknown as { __stub: typeof stub }).__stub = stub;

const { refreshLiveActivityTransit } = await import("@/services/live-activity/notify");

// 09:10（JST）の発車をまたぐ範囲
const DEPARTURE = Date.parse("2026-12-10T00:10:00.000Z") / 1000;

beforeEach(() => {
  stub.sent.length = 0;
  current = record("移動A", "t1");
  next = record("移動B", "t2");
});

test("切り替えと重なっても、項目名と経路は同じ記録のもの", async () => {
  await refreshLiveActivityTransit("u", DEPARTURE - 15, DEPARTURE);

  assert.equal(stub.sent.length, 1);
  const state = stub.sent[0].aps["content-state"];
  assert.equal(state.title, "移動A");
  assert.equal(state.transit?.rides[0].from, "大阪");
});

test("移動に紐づかない記録へは送らない", async () => {
  current = record("仕事", null);

  await refreshLiveActivityTransit("u", DEPARTURE - 15, DEPARTURE);

  assert.equal(stub.sent.length, 0);
});
