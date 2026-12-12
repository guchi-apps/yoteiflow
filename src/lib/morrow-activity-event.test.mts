import assert from "node:assert/strict";
import test from "node:test";
import { buildMorrowActivityEvent, classifyActivityKind } from "@/lib/morrow-activity-event";

test("種類コード", () => {
  assert.equal(classifyActivityKind({ title: "睡眠" }, "睡眠"), "sleep");
  assert.equal(classifyActivityKind({ title: "仕事" }, "睡眠"), "work");
  assert.equal(classifyActivityKind({ title: "移動" }, "睡眠"), "travel");
  assert.equal(classifyActivityKind({ title: "何か", travelId: "t1" }, "睡眠"), "travel");
  assert.equal(classifyActivityKind({ title: "遊び" }, "睡眠"), "other");
  assert.equal(classifyActivityKind({ title: "昼寝" }, "昼寝"), "sleep");
});

test("本文に自由文を含めず、eventIdは再送で同じになる", () => {
  const input = {
    type: "activity.started" as const,
    rowId: "r1",
    startedAt: new Date("2026-12-12T00:00:00Z"),
    occurredAt: new Date("2026-12-12T00:00:00Z"),
    kind: "sleep" as const,
  };
  const a = buildMorrowActivityEvent(input);
  assert.deepEqual(a, buildMorrowActivityEvent(input));
  assert.notEqual(a.eventId, buildMorrowActivityEvent({ ...input, type: "activity.stopped" }).eventId);
  assert.deepEqual(Object.keys(a).sort(), ["eventId", "occurredAt", "ref", "source", "type"]);
  assert.deepEqual(Object.keys(a.ref).sort(), ["kind", "recordId"]);
});
