import assert from "node:assert/strict";
import test from "node:test";

import { writeWithMergedNote } from "@/lib/work-sync/note-write";
import { GENERATED_NOTE } from "@/lib/work-generated-note";

function fake(note: string | null, interrupt: (count: number) => string | null = () => null) {
  const state = { note, version: 0, writes: 0, sent: [] as (string | undefined)[] };
  const gateway = {
    read: async () => ({ note: state.note, updatedAt: new Date(state.version), machineTexts: [] }),
    write: async (next: string | undefined, expected: Date | undefined) => {
      state.writes += 1;
      const added = interrupt(state.writes);
      if (added !== null) {
        state.note = added;
        state.version += 1;
      }
      if (expected && expected.getTime() !== state.version) return false;
      state.sent.push(next);
      if (next !== undefined) state.note = next;
      state.version += 1;
      return true;
    },
  };
  return { state, gateway };
}

test("読んだ後に追記が入ったら読み直し、追記を残して固定文を置く", async () => {
  const { state, gateway } = fake("座席", (count) => (count === 1 ? "座席\n予約番号" : null));
  await writeWithMergedNote(gateway);
  assert.equal(state.note, `${GENERATED_NOTE}\n座席\n予約番号`);
  assert.equal(state.writes, 2);
});

test("メモが変わらなければ送らず、同時の追記があっても上書きしない", async () => {
  const { state, gateway } = fake(`${GENERATED_NOTE}\n座席`, () => "追記後");
  await writeWithMergedNote(gateway);
  assert.deepEqual(state.sent, [undefined]);
  assert.equal(state.note, "追記後");
});

test("競合が続くときは書かずに失敗する", async () => {
  const { state, gateway } = fake("座席", (count) => `座席${count}`);
  await assert.rejects(() => writeWithMergedNote(gateway));
  assert.deepEqual(state.sent, []);
  assert.equal(state.writes, 3);
});
