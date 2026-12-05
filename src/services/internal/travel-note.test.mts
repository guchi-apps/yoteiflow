import assert from "node:assert/strict";
import test from "node:test";

import {
  parseTravelNotePatch,
  runTravelNoteUpdate,
  type NotePlanRow,
  type TravelNoteGateway,
} from "@/services/internal/travel-note";

test("本文は note か appendNote の一方だけ", () => {
  assert.equal(parseTravelNotePatch({ note: "" }).ok, true);
  assert.equal(parseTravelNotePatch({ appendNote: "座席" }).ok, true);
  for (const body of [{}, { note: "a", appendNote: "b" }, { appendNote: " " }, { note: null }, [], null]) {
    assert.equal(parseTravelNotePatch(body).ok, false);
  }
  const extra = parseTravelNotePatch({ note: "a", departAt: "x" });
  assert.ok(!extra.ok && extra.error === "unsupported_field");
});

function gateway(initial: Partial<NotePlanRow> = {}, onSave?: () => void) {
  const state = {
    row: {
      id: "t1",
      note: "元",
      routeDetail: null,
      updatedAt: new Date(0),
      googleEventId: null,
      googleCalendarId: null,
      ...initial,
    } as NotePlanRow,
    exports: 0,
  };
  const impl: TravelNoteGateway<NotePlanRow> = {
    load: async (id) => (id === state.row.id ? { ...state.row } : null),
    save: async (row, data) => {
      onSave?.();
      if (row.updatedAt.getTime() !== state.row.updatedAt.getTime()) return null;
      state.row = { ...state.row, ...data, updatedAt: new Date(row.updatedAt.getTime() + 1) };
      return { ...state.row };
    },
    export: async () => {
      state.exports += 1;
      return { status: "exported" };
    },
  };
  return { state, impl, touch: (note: string) => (state.row = { ...state.row, note, updatedAt: new Date(100) }) };
}

test("追記の結果と直前の内容を返し、未書き出しならGoogleへ書かない", async () => {
  const { state, impl } = gateway();
  const outcome = await runTravelNoteUpdate(impl, "t1", { mode: "append", text: "座席" });
  assert.deepEqual(outcome, {
    kind: "ok",
    id: "t1",
    note: "元\n座席",
    previousNote: "元",
    googleExport: { status: "skipped", reason: "not_exported" },
  });
  assert.equal(state.exports, 0);
});

test("書き出し済みなら反映し、消去は null で保存する", async () => {
  const { state, impl } = gateway({ googleEventId: "e1", googleCalendarId: "c1" });
  const outcome = await runTravelNoteUpdate(impl, "t1", { mode: "replace", text: "" });
  assert.ok(outcome.kind === "ok" && outcome.note === "" && outcome.googleExport.status === "exported");
  assert.equal(state.row.note, null);
  assert.equal(state.exports, 1);
});

test("移動が無ければ not_found、長すぎれば何も変えない", async () => {
  const { state, impl } = gateway();
  assert.equal((await runTravelNoteUpdate(impl, "other", { mode: "replace", text: "x" })).kind, "not_found");
  assert.equal((await runTravelNoteUpdate(impl, "t1", { mode: "replace", text: "a".repeat(2001) })).kind, "too_long");
  assert.equal(state.row.note, "元");
});

test("同時の書き込みは読み直して、先のメモを失わない", async () => {
  let interrupted = false;
  const fake = gateway({}, () => {
    if (!interrupted) {
      interrupted = true;
      fake.touch("元\n先の追記");
    }
  });
  const outcome = await runTravelNoteUpdate(fake.impl, "t1", { mode: "append", text: "座席" });
  assert.ok(outcome.kind === "ok");
  assert.equal(fake.state.row.note, "元\n先の追記\n座席");
});
