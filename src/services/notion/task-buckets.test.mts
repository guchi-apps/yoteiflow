import assert from "node:assert/strict";
import test from "node:test";

import { classifyTasks, sortDoneTasks, taskBucketLabels } from "@/services/notion/task-buckets";
import type { TaskItem } from "@/types/calendar";

function makeTask(overrides: Partial<TaskItem> & { id: string }): TaskItem {
  return {
    kind: "task",
    title: overrides.id,
    due: null,
    hasTime: false,
    planned: null,
    plannedHasTime: false,
    done: false,
    skipped: false,
    canSkip: true,
    canPlan: true,
    progress: null,
    canProgress: false,
    priority: null,
    tags: [],
    memo: null,
    recurrence: null,
    links: [],
    url: null,
    ...overrides,
  };
}

const dateKeyOf = (due: string) => due.slice(0, 10);

test("完了したタスクは done バケットへ、対応しないタスクは skipped バケットへ分かれる（issue #858）", () => {
  const done = makeTask({ id: "done", done: true, skipped: false });
  const skipped = makeTask({ id: "skipped", done: true, skipped: true });

  const buckets = classifyTasks([done, skipped], "2026-09-28", dateKeyOf);

  assert.deepEqual(buckets.done, [done]);
  assert.deepEqual(buckets.skipped, [skipped]);
});

test("未完了タスクは期限との比較で overdue/today/upcoming/someday に振り分けられる", () => {
  const overdue = makeTask({ id: "overdue", due: "2026-09-27" });
  const today = makeTask({ id: "today", due: "2026-09-28" });
  const upcoming = makeTask({ id: "upcoming", due: "2027-02-01" });
  const someday = makeTask({ id: "someday", due: null });

  const buckets = classifyTasks([overdue, today, upcoming, someday], "2026-09-28", dateKeyOf);

  assert.deepEqual(buckets.overdue, [overdue]);
  assert.deepEqual(buckets.today, [today]);
  assert.deepEqual(buckets.upcoming, [upcoming]);
  assert.deepEqual(buckets.someday, [someday]);
});

test("sortDoneTasks は skipped バケットにもそのまま使え、期限の新しい順に並ぶ", () => {
  const older = makeTask({ id: "older", done: true, skipped: true, due: "2026-09-01" });
  const newer = makeTask({ id: "newer", done: true, skipped: true, due: "2026-09-20" });

  assert.deepEqual(sortDoneTasks([older, newer]), [newer, older]);
});

test("期限は明日・今週・来週・今月に細分化される（2026-09-28は月曜・日曜始まり）（issue #903）", () => {
  const ids = ["2026-09-29", "2026-10-03", "2026-10-04", "2026-10-10", "2026-10-11"];
  const tasks = ids.map((due) => makeTask({ id: due, due }));

  const buckets = classifyTasks(tasks, "2026-09-28", dateKeyOf, "due", 0);

  assert.deepEqual(buckets.tomorrow.map((t) => t.id), ["2026-09-29"]);
  assert.deepEqual(buckets.thisWeek.map((t) => t.id), ["2026-10-03"]);
  assert.deepEqual(buckets.nextWeek.map((t) => t.id), ["2026-10-04", "2026-10-10"]);
  assert.deepEqual(buckets.month1.map((t) => t.id), ["2026-10-11"]);
});

test("週の開始曜日が月曜なら日曜は今週に入る", () => {
  const sunday = makeTask({ id: "sun", due: "2026-10-04" });
  const monday = makeTask({ id: "mon", due: "2026-10-05" });

  const buckets = classifyTasks([sunday, monday], "2026-09-28", dateKeyOf, "due", 1);

  assert.deepEqual(buckets.thisWeek, [sunday]);
  assert.deepEqual(buckets.nextWeek, [monday]);
});

test("明日が来週に当たる日でも明日は tomorrow に入る", () => {
  const tomorrow = makeTask({ id: "t", due: "2026-10-04" });

  // 2026-10-03は土曜、日曜始まりなので明日(日)は来週の頭。
  const buckets = classifyTasks([tomorrow], "2026-10-03", dateKeyOf, "due", 0);

  assert.deepEqual(buckets.tomorrow, [tomorrow]);
});

test("basis が planned なら予定日を優先し、無ければ期限で分類する（issue #903）", () => {
  const plannedSoon = makeTask({ id: "a", due: "2026-12-01", planned: "2026-09-28" });
  const plannedOnly = makeTask({ id: "b", planned: "2026-09-27" });
  const dueOnly = makeTask({ id: "c", due: "2026-09-29" });

  const buckets = classifyTasks([plannedSoon, plannedOnly, dueOnly], "2026-09-28", dateKeyOf, "planned");

  assert.deepEqual(buckets.today, [plannedSoon]);
  assert.deepEqual(buckets.overdue, [plannedOnly]);
  assert.deepEqual(buckets.tomorrow, [dueOnly]);

  const dueBasis = classifyTasks([plannedOnly], "2026-09-28", dateKeyOf, "due");
  assert.deepEqual(dueBasis.someday, [plannedOnly]);
});

test("来週より先は今月・翌月から3か月・今後に分かれ、年をまたぐ（issue #1816）", () => {
  const ids = ["2026-12-13", "2026-12-31", "2027-01-01", "2027-02-28", "2027-03-31", "2027-04-01"];
  const tasks = ids.map((due) => makeTask({ id: due, due }));

  const buckets = classifyTasks(tasks, "2026-12-01", dateKeyOf, "due", 0);

  assert.deepEqual(buckets.thisMonth.map((t) => t.id), ["2026-12-13", "2026-12-31"]);
  assert.deepEqual(buckets.month1.map((t) => t.id), ["2027-01-01"]);
  assert.deepEqual(buckets.month2.map((t) => t.id), ["2027-02-28"]);
  assert.deepEqual(buckets.month3.map((t) => t.id), ["2027-03-31"]);
  assert.deepEqual(buckets.upcoming.map((t) => t.id), ["2027-04-01"]);

  const labels = taskBucketLabels("2026-12-01");
  assert.deepEqual([labels.month1, labels.month2, labels.month3], ["2027年1月", "2027年2月", "2027年3月"]);
  assert.equal(taskBucketLabels("2026-10-31").month3, "2027年1月");
});

test("来週が翌月にかかる日は来週を優先する", () => {
  const nextWeek = makeTask({ id: "w", due: "2027-01-05" });

  const buckets = classifyTasks([nextWeek], "2026-12-28", dateKeyOf, "due", 0);

  assert.deepEqual(buckets.nextWeek, [nextWeek]);
  assert.deepEqual(buckets.month1, []);
});

test("今日が31日でも年月の区分は飛ばない", () => {
  const february = makeTask({ id: "feb", due: "2027-02-01" });

  const buckets = classifyTasks([february], "2026-12-31", dateKeyOf, "due", 0);

  assert.deepEqual(buckets.month2, [february]);
  assert.equal(taskBucketLabels("2026-12-31").month2, "2027年2月");
});
