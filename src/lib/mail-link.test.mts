import assert from "node:assert/strict";
import { test } from "node:test";

import {
  interpretArchiveResponse,
  mailInfoCaption,
  parseSourceMail,
  shouldAskMailArchive,
  SourceMailInputError,
} from "@/lib/mail-link";

test("sourceMail が無ければ null", () => {
  assert.equal(parseSourceMail(undefined), null);
  assert.equal(parseSourceMail(null), null);
});

test("sourceMail を受けて、件名・差出人の空白を詰めて受信日時をISOへ直す", () => {
  assert.deepEqual(
    parseSourceMail({ messageId: "18c2f0a1b2", subject: " お荷物\n お届けのお知らせ ", from: "ヤマト運輸", receivedAt: "2026-11-28T10:00:00+09:00" }),
    { messageId: "18c2f0a1b2", subject: "お荷物 お届けのお知らせ", from: "ヤマト運輸", receivedAt: "2026-11-28T01:00:00.000Z" },
  );
});

test("IMAPの長いメッセージIDも受ける", () => {
  const id = "SU5CT1g.1700000000.12345";
  assert.equal(parseSourceMail({ messageId: id })?.messageId, id);
  assert.equal(parseSourceMail({ messageId: id })?.subject, "");
  assert.equal(parseSourceMail({ messageId: id })?.from, null);
});

test("長い件名は断らずに切る", () => {
  assert.equal(parseSourceMail({ messageId: "abc", subject: "あ".repeat(500) })?.subject.length, 300);
});

test("形の違う sourceMail は断る", () => {
  assert.throws(() => parseSourceMail("abc"), SourceMailInputError);
  assert.throws(() => parseSourceMail({ messageId: "../x y" }), SourceMailInputError);
  assert.throws(() => parseSourceMail({ messageId: "abc", receivedAt: "きのう" }), SourceMailInputError);
  assert.throws(() => parseSourceMail({ messageId: "abc", body: "本文" }), /unknown_field:sourceMail.body/);
});

const mail = { subject: "件名", from: "差出人", receivedAt: null, archivedAt: null };

test("完了にしたときだけ、未アーカイブの元メールを確かめる", () => {
  assert.equal(shouldAskMailArchive({ mail }, true, "saved"), true);
  assert.equal(shouldAskMailArchive({ mail }, false, "saved"), false, "完了を外したとき");
  assert.equal(shouldAskMailArchive({ mail }, true, "queued"), false, "端末にためた");
  assert.equal(shouldAskMailArchive({ mail: null }, true, "saved"), false, "紐づけ無し");
  assert.equal(shouldAskMailArchive({}, true, "saved"), false, "古い保存済みの応答");
  assert.equal(shouldAskMailArchive({ mail: { ...mail, archivedAt: "2026-11-29T00:00:00.000Z" } }, true, "saved"), false, "アーカイブ済み");
});

test("元のメール行の説明は差出人と受信日（設定のタイムゾーン）", () => {
  assert.equal(mailInfoCaption({ ...mail, receivedAt: "2026-11-27T16:00:00.000Z" }, "Asia/Tokyo"), "差出人 ・ 11/28 受信");
  assert.equal(mailInfoCaption({ ...mail, from: null }, "Asia/Tokyo"), "");
});

test("AIDEの応答を結果に直す", () => {
  assert.deepEqual(interpretArchiveResponse(200, { ok: true }), { ok: true });
  assert.equal(interpretArchiveResponse(200, { ok: false }).ok, false, "ok が無い200は成功にしない");
  const kind = (status: number, body: unknown = null) => {
    const result = interpretArchiveResponse(status, body);
    return result.ok ? "ok" : result.kind;
  };
  assert.equal(kind(404), "not_found");
  assert.equal(kind(403, { error: "not_owner" }), "not_owner");
  assert.equal(kind(503), "unconfigured");
  assert.equal(kind(401), "unconfigured");
  assert.equal(kind(500), "failed");
});
