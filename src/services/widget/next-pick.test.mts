import assert from "node:assert/strict";
import { test } from "node:test";

import { pickNextEvents, workLabel } from "@/services/widget/next-pick";

const ev = (title: string, date: string, start: string | null, end: string | null) => ({
  title, allDay: start === null, date, start, end, detail: null,
});
const now = new Date("2026-12-06T05:00:00Z");

test("今日の済んだ予定は出さず、今日に残りが無ければ明日の予定が先頭になる", () => {
  const picked = pickNextEvents(
    [
      ev("朝会", "2026-12-06", "2026-12-06T00:00:00Z", "2026-12-06T01:00:00Z"),
      ev("明日の会議", "2026-12-07", "2026-12-07T01:00:00Z", "2026-12-07T02:00:00Z"),
    ],
    now, "2026-12-06", "2026-12-07",
  );
  assert.deepEqual(picked.map((e) => e.title), ["明日の会議"]);
});

test("今日のこれからの予定が先、続けて明日。2件に限らず並べる", () => {
  const picked = pickNextEvents(
    [
      ev("明日", "2026-12-07", "2026-12-07T01:00:00Z", "2026-12-07T02:00:00Z"),
      ev("夕食", "2026-12-06", "2026-12-06T10:00:00Z", "2026-12-06T11:00:00Z"),
      ev("打合せ", "2026-12-06", "2026-12-06T06:00:00Z", "2026-12-06T07:00:00Z"),
      ev("明後日", "2026-12-08", "2026-12-08T01:00:00Z", "2026-12-08T02:00:00Z"),
    ],
    now, "2026-12-06", "2026-12-07",
  );
  assert.deepEqual(picked.map((e) => e.title), ["打合せ", "夕食", "明日"]);
});

test("+09:00の予定とUTC表記の移動が混ざっても時刻順に並ぶ", () => {
  const picked = pickNextEvents(
    [
      ev("予定9時", "2026-12-07", "2026-12-07T09:00:00+09:00", "2026-12-07T10:00:00+09:00"),
      ev("移動17時半", "2026-12-07", "2026-12-07T08:30:00.000Z", "2026-12-07T09:00:00.000Z"),
      ev("予定12時", "2026-12-07", "2026-12-07T12:00:00+09:00", "2026-12-07T13:00:00+09:00"),
    ],
    now, "2026-12-06", "2026-12-07",
  );
  assert.deepEqual(picked.map((e) => e.title), ["予定9時", "予定12時", "移動17時半"]);
});

test("勤務先の文字", () => {
  const base = { title: "", place: "在宅", businessTrip: false, annualLeave: null, companyHoliday: false };
  assert.equal(workLabel(base), "在宅");
  assert.equal(workLabel({ ...base, businessTrip: true, title: "大阪" }), "出張 大阪");
  assert.equal(workLabel({ ...base, annualLeave: "全休" }), "年休");
  assert.equal(workLabel({ ...base, place: null }), null);
});

import { hourInZone, infoDayFor, travelWidgetTitle } from "@/services/widget/next-pick";

test("下部欄の対象日は8時を境に今日から明日へ切り替わる", () => {
  assert.equal(infoDayFor(7), "today");
  assert.equal(infoDayFor(8), "tomorrow");
  assert.equal(hourInZone(new Date("2026-12-05T22:59:00Z"), "Asia/Tokyo"), 7);
  assert.equal(hourInZone(new Date("2026-12-05T23:00:00Z"), "Asia/Tokyo"), 8);
  assert.equal(hourInZone(new Date("2026-12-05T15:00:00Z"), "Asia/Tokyo"), 0);
});

test("移動の見出しは交通手段の絵文字と行き先", () => {
  assert.equal(travelWidgetTitle("PUBLIC_TRANSIT", "大阪駅"), "🚃 大阪駅");
  assert.equal(travelWidgetTitle("CAR", "梅田"), "🚗 梅田");
});
