import assert from "node:assert/strict";
import { test } from "node:test";

import { toInternalPendingWork } from "@/services/internal/work-pending";
import { workTodos, type WorkRecordItem } from "@/types/work";

function rec(over: Partial<WorkRecordItem>): WorkRecordItem {
  return {
    id: "r",
    title: "大阪",
    startDate: "2026-12-01",
    endDate: "2026-12-02",
    place: null,
    annualLeave: null,
    businessTrip: true,
    companyHoliday: false,
    preApplied: false,
    postRegistered: false,
    memo: "秘密のメモ",
    ...over,
  } as WorkRecordItem;
}

test("終了後の出張は事前申請・事後登録の両方が挙がり、メモは返さない", () => {
  const [r] = toInternalPendingWork([rec({})], "2026-12-12");
  assert.deepEqual(r.todos, ["pre_apply", "post_register"]);
  assert.equal(r.kind, "business_trip");
  assert.equal(r.path, "/work?month=2026-12");
  assert.ok(!("memo" in r) && !("title" in r));
});

test("事後登録は終了日を過ぎるまで挙げない", () => {
  const [r] = toInternalPendingWork([rec({ endDate: "2026-12-20" })], "2026-12-12");
  assert.deepEqual(r.todos, ["pre_apply"]);
});

test("申請済み・会社休業日・出張でない記録は挙げず、年休は事前申請のみ", () => {
  const out = toInternalPendingWork(
    [
      rec({ id: "a", preApplied: true, postRegistered: true }),
      rec({ id: "b", companyHoliday: true }),
      rec({ id: "c", businessTrip: false }),
      rec({ id: "d", businessTrip: false, annualLeave: "全休" }),
    ],
    "2026-12-12",
  );
  assert.deepEqual(out.map((r) => [r.id, r.kind, r.todos]), [["d", "annual_leave", ["pre_apply"]]]);
});

test("/api/work/alerts と同じ記録・同じ件数で挙がる", () => {
  const records = [
    rec({ id: "a" }),
    rec({ id: "b", preApplied: true, endDate: "2026-12-30" }),
    rec({ id: "c", businessTrip: false, annualLeave: "全休", startDate: "2026-12-25" }),
  ];
  const today = "2026-12-12";
  const alertsCount = records.reduce((n, r) => n + workTodos(r, today).length, 0);
  const out = toInternalPendingWork(records, today);
  assert.equal(out.reduce((n, r) => n + r.todos.length, 0), alertsCount);
  assert.deepEqual(out.map((r) => r.id), ["a", "c"]);
});
