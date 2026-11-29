import assert from "node:assert/strict";
import { test } from "node:test";

import {
  mergeActivityRecordUpdate,
  parseLocalDateTime,
  parseRecordRange,
  toInternalActivityRecord,
} from "@/services/internal/activities";

const options = {
  timeZone: "Asia/Tokyo",
  now: new Date("2026-09-08T12:00:00+09:00"),
  maxTitleLength: 40,
};

const record = {
  id: "a",
  summary: "仕事",
  start: { dateTime: "2026-09-07T10:00:05+09:00" },
  end: { dateTime: "2026-09-07T10:00:50+09:00" },
};

test("壁時計は設定タイムゾーンで解釈し、形の違う値は受けない", () => {
  assert.equal(
    parseLocalDateTime("2026-09-07T09:30", "Asia/Tokyo")?.toISOString(),
    "2026-09-07T00:30:00.000Z",
  );
  assert.equal(parseLocalDateTime("2026-09-07T09:30:00Z", "Asia/Tokyo"), null);
  assert.equal(parseLocalDateTime("2026-02-30T09:30", "Asia/Tokyo"), null);
  assert.equal(parseLocalDateTime("2026-09-07T24:00", "Asia/Tokyo"), null);
});

test("項目名だけ直すと時刻は秒まで今のまま", () => {
  const r = mergeActivityRecordUpdate(record, { title: "休憩" }, options);
  assert.ok(r.ok);
  assert.equal(r.input.title, "休憩");
  assert.equal(r.input.start, record.start.dateTime);
  assert.equal(r.input.end, record.end.dateTime);
});

test("日をまたぐ終了へ直せる", () => {
  const r = mergeActivityRecordUpdate(record, { end: "2026-09-08T01:00" }, options);
  assert.ok(r.ok);
  assert.equal(r.input.end, "2026-09-07T16:00:00.000Z");
  assert.equal(r.input.title, "仕事");
});

test("未来・開始以前の終了・変更なし・空の項目名は断る", () => {
  const code = (body: Parameters<typeof mergeActivityRecordUpdate>[1]) => {
    const r = mergeActivityRecordUpdate(record, body, options);
    return r.ok ? "ok" : r.error;
  };
  assert.equal(code({ end: "2026-09-08T13:00" }), "future_time");
  assert.equal(code({ end: "2026-09-07T09:00" }), "end_before_start");
  assert.equal(code({}), "nothing_to_update");
  assert.equal(code({ title: " " }), "invalid_title");
});

test("終日の予定は記録として扱わない", () => {
  const allDay = { id: "b", start: { date: "2026-09-07" }, end: { date: "2026-09-08" } };
  assert.equal(toInternalActivityRecord(allDay, "c", "Asia/Tokyo"), null);
  const r = mergeActivityRecordUpdate(allDay, { title: "x" }, options);
  assert.equal(r.ok, false);
});

test("期間は省略時に今日までの1週間で、31日を超えない", () => {
  const r = parseRecordRange(null, null, "2026-09-07", "Asia/Tokyo");
  assert.ok(r.ok);
  assert.equal(r.from, "2026-09-01");
  assert.equal(r.timeMin, "2026-08-31T15:00:00.000Z");
  assert.equal(r.timeMax, "2026-09-07T15:00:00.000Z");
  assert.equal(parseRecordRange("2026-08-01", "2026-09-01", "2026-09-07", "Asia/Tokyo").ok, false);
  assert.equal(parseRecordRange("2026-09-08", "2026-09-07", "2026-09-07", "Asia/Tokyo").ok, false);
});
