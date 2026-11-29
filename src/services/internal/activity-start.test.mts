import assert from "node:assert/strict";
import { test } from "node:test";

import { runInternalStart, type ActivityStartDeps, type ExpectedState } from "@/services/internal/activity-start";
import {
  DuplicateOperationKeyError,
  STALE_PROCESSING_MS,
  type OperationRecord,
  type OperationStore,
} from "@/services/internal/task-operations";
import type { ActivitySavedRange, RunningActivityItem } from "@/types/activity";

const NOW = new Date("2026-11-29T10:00:00.000Z");
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function memoryStore(): OperationStore {
  const records = new Map<string, OperationRecord>();
  return {
    async create(data) {
      if (records.has(data.idempotencyKey)) throw new DuplicateOperationKeyError();
      const record = { ...data, id: data.idempotencyKey, state: "PROCESSING", result: null, updatedAt: NOW };
      records.set(record.id, record);
      return { ...record };
    },
    async find(_userId, key) {
      const record = records.get(key);
      return record ? { ...record } : null;
    },
    async takeOver(record, data) {
      const current = records.get(record.id)!;
      if (current.state !== record.state) return null;
      Object.assign(current, data, { state: "PROCESSING" });
      return { ...current };
    },
    async update(id, data) {
      Object.assign(records.get(id)!, data);
    },
  };
}

/** 記録中の行1件と、書き出した予定を持つ。`await` ごとに他の要求が割り込める。 */
function world(initial: RunningActivityItem | null) {
  const state = { running: initial, saved: [] as string[], failStop: false, failAfterInsert: false };
  const deps: ActivityStartDeps = {
    store: memoryStore(),
    now: () => NOW,
    async getRunning() {
      await tick();
      return state.running;
    },
    resolveStartedAt: (at, now) => at ?? now,
    async resolveCalendarId() {
      await tick();
      return "cal";
    },
    async stopExpected(_userId, endedAt, expected) {
      await tick();
      const current = state.running;
      if (
        !current ||
        current.title !== expected.title ||
        new Date(current.startedAt).getTime() !== expected.startedAt.getTime()
      ) {
        return null;
      }
      if (state.failStop) throw new Error("google down");
      state.running = null;
      await tick(); // Googleへの書き出し中は、記録中の行が無い
      state.saved.push(current.title);
      return { start: current.startedAt, end: endedAt.toISOString() } satisfies ActivitySavedRange;
    },
    async insertRunning(_userId, row) {
      await tick();
      if (state.running) return false;
      state.running = { ...row, startedAt: row.startedAt.toISOString() };
      if (state.failAfterInsert) throw new Error("db response lost");
      return true;
    },
  };
  return { state, deps };
}

const record = (title: string, startedAt = "2026-11-29T09:00:00.000Z"): RunningActivityItem => ({
  title,
  calendarId: "cal",
  startedAt,
});
const expectedOf = (item: RunningActivityItem): ExpectedState => ({ title: item.title, startedAt: new Date(item.startedAt) });

function start(deps: ActivityStartDeps, key: string, title: string, expected: ExpectedState) {
  return runInternalStart(
    deps,
    { userId: "u", idempotencyKey: key, requestHash: JSON.stringify([title, expected]) },
    { title },
    expected,
  );
}

test("応答を失った開始の再送は、切り替え先の記録を終わらせない", async () => {
  const { state, deps } = world(null);
  await start(deps, "key-a", "A", null);
  state.running = record("B"); // 画面でBへ切り替えた

  const replay = await start(deps, "key-a", "A", null);
  assert.equal(replay.kind === "done" && replay.replayed, true);
  assert.equal(state.running.title, "B");
  assert.deepEqual(state.saved, []);

  // キーを作り直して同じ前提で送り直しても、記録が違うので何もしない
  const retried = await start(deps, "key-a2", "A", null);
  assert.equal(retried.kind === "done" && retried.result.status, "record_changed");
  assert.equal(state.running.title, "B");
  assert.deepEqual(state.saved, []);
});

test("止めた後に届いた再送は、記録を再開しない", async () => {
  const { state, deps } = world(null);
  await start(deps, "key-a", "A", null);
  state.running = null;

  await start(deps, "key-a", "A", null);
  assert.equal(state.running, null);
});

test("同じキーの同時到着は1回だけ実行する", async () => {
  const x = record("X");
  const { state, deps } = world(x);
  const outcomes = await Promise.all([
    start(deps, "key-a", "A", expectedOf(x)),
    start(deps, "key-a", "A", expectedOf(x)),
  ]);

  assert.deepEqual(outcomes.map((o) => o.kind).sort(), ["done", "in_progress"]);
  assert.deepEqual(state.saved, ["X"]);
  assert.equal(state.running?.title, "A");
});

test("別のキーの同時の切り替えは、前の記録を1回だけ締めて上書きしない", async () => {
  const x = record("X");
  const { state, deps } = world(x);
  const outcomes = await Promise.all([
    start(deps, "key-a", "A", expectedOf(x)),
    start(deps, "key-c", "C", expectedOf(x)),
  ]);
  const statuses = outcomes.map((o) => (o.kind === "done" ? o.result.status : o.kind)).sort();

  assert.deepEqual(statuses, ["record_changed", "started"]);
  assert.deepEqual(state.saved, ["X"]);
});

test("何も記録していないときの同時の開始は、後の行で上書きしない", async () => {
  const { state, deps } = world(null);
  const outcomes = await Promise.all([start(deps, "key-a", "A", null), start(deps, "key-c", "C", null)]);
  const statuses = outcomes.map((o) => (o.kind === "done" ? o.result.status : o.kind)).sort();

  assert.deepEqual(statuses, ["record_changed", "started"]);
  assert.deepEqual(state.saved, []);
});

test("同じ項目を記録中なら何もしない", async () => {
  const { state, deps } = world(record("A"));
  const outcome = await start(deps, "key-a", "A", null);

  assert.equal(outcome.kind === "done" && outcome.result.status, "already_running");
  assert.deepEqual(state.saved, []);
});

test("書き出しに失敗した要求は、同じキーで再試行できる", async () => {
  const x = record("X");
  const { state, deps } = world(x);
  state.failStop = true;
  await assert.rejects(start(deps, "key-a", "A", expectedOf(x)), /google down/);
  assert.equal(state.running?.title, "X");

  state.failStop = false;
  const outcome = await start(deps, "key-a", "A", expectedOf(x));
  assert.equal(outcome.kind === "done" && outcome.result.status, "started");
  assert.deepEqual(state.saved, ["X"]);
});

test("行を置いたあと成功を記録する前に止まった開始は、引き取っても実行し直さない", async () => {
  const { state, deps } = world(null);
  const update = deps.store.update;
  deps.store.update = async () => {
    throw new Error("process stopped");
  };
  await assert.rejects(start(deps, "key-a", "A", null), /process stopped/);
  assert.equal(state.running?.title, "A");

  deps.store.update = update;
  state.running = null; // 利用者が画面から止めた
  deps.now = () => new Date(NOW.getTime() + STALE_PROCESSING_MS);

  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await start(deps, "key-a", "A", null)).kind, "reconciliation_required");
    assert.equal(state.running, null);
  }
});

test("行を置く途中の失敗は、同じキーの再送でも実行し直さない", async () => {
  const { state, deps } = world(null);
  state.failAfterInsert = true;
  await assert.rejects(start(deps, "key-a", "A", null), /db response lost/);

  state.failAfterInsert = false;
  state.running = null;
  assert.equal((await start(deps, "key-a", "A", null)).kind, "reconciliation_required");
  assert.equal(state.running, null);
});

test("同じキーを別の内容に使い回せない", async () => {
  const { deps } = world(null);
  await start(deps, "key-a", "A", null);
  await assert.rejects(start(deps, "key-a", "B", null), /idempotency_key_reused/);
});
