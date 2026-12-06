import assert from "node:assert/strict";
import test from "node:test";

import { resolveScheduleDate } from "@/lib/widget-schedule-date";

const today = "2026-12-06";

test("未指定は今日", () => {
  assert.equal(resolveScheduleDate(null, today), today);
});

test("前後7日は通し、8日は断る", () => {
  assert.equal(resolveScheduleDate("2026-12-13", today), "2026-12-13");
  assert.equal(resolveScheduleDate("2026-11-29", today), "2026-11-29");
  assert.equal(resolveScheduleDate("2026-12-14", today), null);
  assert.equal(resolveScheduleDate("2026-11-28", today), null);
});

test("形式違い・実在しない日付は断る", () => {
  for (const bad of ["", "2026-1-5", "2026-02-30", "20261206", "2026-12-06T00:00", "abc"]) {
    assert.equal(resolveScheduleDate(bad, today), null, bad);
  }
});
