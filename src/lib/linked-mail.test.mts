import assert from "node:assert/strict";
import { test } from "node:test";

import { linkedMailRow, linkedMailUrl, parseLinkedMailQuery, parseLinkedMails } from "@/lib/linked-mail";

const ok = {
  messageId: "main~abc.1.2",
  status: "ok",
  subject: "【EX予約】新幹線予約内容",
  from: "エクスプレス予約",
  receivedAt: "2026-12-04T08:00:00.000Z",
};

test("問い合わせは予定と移動だけを受ける", () => {
  assert.deepEqual(parseLinkedMailQuery("travel", "cm123"), { kind: "travel", targetId: "cm123" });
  assert.equal(parseLinkedMailQuery("task", "cm123"), null);
  assert.equal(parseLinkedMailQuery("event", ""), null);
  assert.equal(parseLinkedMailQuery("event", "a b"), null);
  assert.equal(parseLinkedMailQuery(null, null), null);
});

test("応答の形が違えば null、紐づけが無ければ空", () => {
  assert.equal(parseLinkedMails(null), null);
  assert.equal(parseLinkedMails("<html>"), null);
  assert.equal(parseLinkedMails({ ok: false, mails: [] }), null);
  assert.deepEqual(parseLinkedMails({ ok: true, mails: [] }), []);
});

test("IDの形が違う行は落とし、知らない状態は一時的な失敗にする", () => {
  const mails = parseLinkedMails({
    ok: true,
    mails: [ok, { ...ok, messageId: "../x" }, { ...ok, messageId: ".." }, { ...ok, messageId: "b", status: "?" }],
  });
  assert.deepEqual(
    mails?.map((mail) => [mail.messageId, mail.status, mail.subject]),
    [
      ["main~abc.1.2", "ok", ok.subject],
      ["b", "error", null],
    ],
  );
});

test("10件までにする", () => {
  const mails = parseLinkedMails({ ok: true, mails: Array.from({ length: 12 }, () => ok) });
  assert.equal(mails?.length, 10);
});

test("行の文字は状態で変わる。受信日は設定のタイムゾーン", () => {
  const [mail] = parseLinkedMails({ ok: true, mails: [{ ...ok, receivedAt: "2026-12-03T20:00:00.000Z" }] })!;
  assert.deepEqual(linkedMailRow(mail, "Asia/Tokyo"), {
    title: ok.subject,
    caption: "エクスプレス予約\u300012/4 受信",
  });
  assert.equal(linkedMailRow({ ...mail, status: "not_found" }, "Asia/Tokyo").title, "件名を取得できません");
  assert.equal(linkedMailRow({ ...mail, subject: null }, "Asia/Tokyo").title, "（件名なし）");
});

test("Morrowのメール画面のURL", () => {
  assert.equal(linkedMailUrl("main~abc.1.2"), "https://aide-bot.gucchii.com/mail/main~abc.1.2");
});
