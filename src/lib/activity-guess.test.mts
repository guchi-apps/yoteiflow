import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildGuessDedupeKey,
  guessActivity,
  matchPresetForEvent,
  parseGuessDedupeKey,
  planGuessNotifications,
  shouldSendGuessNotification,
  type GuessInput,
} from "@/lib/activity-guess";

const presets = [
  { id: "p-sleep", name: "睡眠" },
  { id: "p-work", name: "仕事" },
  { id: "p-chore", name: "家事" },
  { id: "p-travel", name: "移動" },
];

const formatTime = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};

const travel = {
  id: "t1",
  origin: "自宅",
  destination: "本社",
  departAt: "2026-12-14T07:50:00Z",
  arriveAt: "2026-12-14T08:40:00Z",
};

const work = {
  id: "e-work",
  title: "本社勤務",
  start: "2026-12-14T08:45:00Z",
  end: "2026-12-14T17:30:00Z",
  workGenerated: true,
};

function input(overrides: Partial<GuessInput>): GuessInput {
  return {
    now: new Date("2026-12-14T09:00:00Z"),
    running: null,
    presets,
    travels: [travel],
    events: [work],
    records: [],
    formatTime,
    ...overrides,
  };
}

describe("matchPresetForEvent", () => {
  it("勤務の自動生成予定は仕事", () => {
    assert.equal(matchPresetForEvent(work, presets)?.name, "仕事");
  });
  it("予定名に含まれるいちばん長い項目名", () => {
    assert.equal(
      matchPresetForEvent({ ...work, workGenerated: false, title: "午後の家事" }, presets)?.name,
      "家事",
    );
  });
  it("当たらなければ null", () => {
    assert.equal(matchPresetForEvent({ ...work, workGenerated: false, title: "打合せ" }, presets), null);
  });
});

describe("guessActivity", () => {
  it("記録中の移動の到着予定を過ぎたら、到着時刻から仕事へ切り替える", () => {
    const guess = guessActivity(
      input({ running: { title: "移動", startedAt: "2026-12-14T07:50:00Z" } }),
    );
    assert.equal(guess?.title, "仕事");
    assert.equal(guess?.switching, true);
    assert.equal(guess?.startAt, "2026-12-14T08:40:00.000Z");
    assert.match(guess?.reason ?? "", /到着予定 8:40/);
  });

  it("移動の到着前なら何も出さない", () => {
    const guess = guessActivity(
      input({
        now: new Date("2026-12-14T08:30:00Z"),
        running: { title: "移動", startedAt: "2026-12-14T07:50:00Z" },
      }),
    );
    assert.equal(guess, null);
  });

  it("移動以外を記録中なら口を出さない", () => {
    assert.equal(guessActivity(input({ running: { title: "家事", startedAt: "2026-12-14T08:50:00Z" } })), null);
  });

  it("記録中の開始が到着より後なら、開始の1分後より前にはしない", () => {
    const guess = guessActivity(
      input({ running: { title: "移動", startedAt: "2026-12-14T08:50:00Z", travelId: "t1" } }),
    );
    assert.equal(guess?.startAt, "2026-12-14T08:51:00.000Z");
  });

  it("何も記録していなければ予定の開始から（直前の記録の終了より前にはしない）", () => {
    const guess = guessActivity(
      input({
        travels: [],
        records: [{ title: "家事", start: "2026-12-14T08:00:00Z", end: "2026-12-14T08:55:00Z" }],
      }),
    );
    assert.equal(guess?.switching, false);
    assert.equal(guess?.startAt, "2026-12-14T08:55:00.000Z");
  });

  it("同じ予定の時間帯に同じ項目の記録があれば出さない", () => {
    const guess = guessActivity(
      input({
        now: new Date("2026-12-14T13:00:00Z"),
        travels: [],
        records: [{ title: "仕事", start: "2026-12-14T08:45:00Z", end: "2026-12-14T12:00:00Z" }],
      }),
    );
    assert.equal(guess, null);
  });

  it("移動の時間帯に何も記録していなければ、出発時刻から移動を勧める", () => {
    const guess = guessActivity(input({ now: new Date("2026-12-14T08:10:00Z") }));
    assert.equal(guess?.title, "移動");
    assert.equal(guess?.travelId, "t1");
    assert.equal(guess?.startAt, "2026-12-14T07:50:00.000Z");
  });
});

describe("通知", () => {
  it("到着予定の10分後に下書きを作る", () => {
    const drafts = planGuessNotifications({
      now: new Date("2026-12-14T07:00:00Z"),
      windowEnd: new Date("2026-12-15T07:00:00Z"),
      presets,
      travels: [travel],
      events: [work],
      formatTime,
    });
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].scheduledAt.toISOString(), "2026-12-14T08:55:00.000Z");
    assert.equal(drafts[0].title, "「仕事」を記録しますか？");
    assert.deepEqual(parseGuessDedupeKey(drafts[0].dedupeKey), { travelId: "t1", title: "仕事" });
  });

  const later = { ...work, start: "2026-12-14T09:10:00Z" };
  const plan = (now: string, events: GuessInput["events"]) =>
    planGuessNotifications({
      now: new Date(now),
      windowEnd: new Date("2026-12-15T07:00:00Z"),
      presets,
      travels: [travel],
      events,
      formatTime,
    });

  it("到着の10分後を過ぎても、後から始まる予定の通知は再計画で残る", () => {
    const [before] = plan("2026-12-14T07:00:00Z", [later]);
    const [after] = plan("2026-12-14T09:00:00Z", [later]);
    assert.equal(after.scheduledAt.toISOString(), "2026-12-14T09:20:00.000Z");
    assert.equal(after.dedupeKey, before.dedupeKey);
  });

  it("送信予定を過ぎた移動は作らない", () => {
    assert.equal(plan("2026-12-14T09:20:00Z", [later]).length, 0);
  });

  it("到着の10分後より前でも、到着より後に始まる予定は開始の10分後に送る", () => {
    const [draft] = plan("2026-12-14T07:00:00Z", [{ ...work, start: "2026-12-14T08:50:00Z" }]);
    assert.equal(draft.scheduledAt.toISOString(), "2026-12-14T09:00:00.000Z");
  });

  it("短い予定は、終わる前に送る", () => {
    const [draft] = plan("2026-12-14T07:00:00Z", [{ ...later, end: "2026-12-14T09:16:00Z" }]);
    assert.equal(draft.scheduledAt.toISOString(), "2026-12-14T09:13:00.000Z");
  });

  it("続く予定が項目に当たらなければ作らない", () => {
    const drafts = planGuessNotifications({
      now: new Date("2026-12-14T07:00:00Z"),
      windowEnd: new Date("2026-12-15T07:00:00Z"),
      presets,
      travels: [travel],
      events: [{ ...work, workGenerated: false, title: "打合せ" }],
      formatTime,
    });
    assert.equal(drafts.length, 0);
  });

  it("鍵の読み戻し（項目名に : を含んでも）", () => {
    assert.deepEqual(parseGuessDedupeKey(buildGuessDedupeKey("t9", travel.arriveAt, "a:b")), {
      travelId: "t9",
      title: "a:b",
    });
    assert.equal(parseGuessDedupeKey("event:x:y"), null);
  });

  it("送る直前の見直し", () => {
    assert.equal(shouldSendGuessNotification(null, "仕事"), true);
    assert.equal(shouldSendGuessNotification({ title: "移動", startedAt: "x" }, "仕事"), true);
    assert.equal(shouldSendGuessNotification({ title: "仕事", startedAt: "x" }, "仕事"), false);
    assert.equal(shouldSendGuessNotification({ title: "家事", startedAt: "x" }, "仕事"), false);
  });
});
