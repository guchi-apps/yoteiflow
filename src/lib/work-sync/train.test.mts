import assert from "node:assert/strict";
import test from "node:test";

import {
  earlyByForReturn,
  lateByForOutbound,
  parseTrainInput,
  trainDuration,
} from "@/lib/work-sync/train";

const train = { id: "t", origin: "自宅", destination: "門真", label: "のぞみ", departMinutes: 450, durationMinutes: 140, isDefault: false, note: null };

test("所要時間は到着 − 出発。到着が出発以前なら翌日着", () => {
  assert.equal(trainDuration(450, 590), 140);
  assert.equal(trainDuration(1320, 60), 180);
});

test("正しい電車は通り、前後の空白は取る", () => {
  const result = parseTrainInput({ origin: " 自宅 ", destination: "門真", label: " のぞみ ", departMinutes: 450, durationMinutes: 140 });
  assert.ok(result.ok);
  assert.equal(result.train.origin, "自宅");
  assert.equal(result.train.label, "のぞみ");
});

test("不正な入力は断る", () => {
  const base = { origin: "自宅", destination: "門真", label: "のぞみ", departMinutes: 450, durationMinutes: 140 };
  assert.equal(parseTrainInput({ ...base, origin: "" }).ok, false);
  assert.equal(parseTrainInput({ ...base, destination: "自宅" }).ok, false);
  assert.equal(parseTrainInput({ ...base, label: " " }).ok, false);
  assert.equal(parseTrainInput({ ...base, departMinutes: 1440 }).ok, false);
  assert.equal(parseTrainInput({ ...base, durationMinutes: 0 }).ok, false);
  assert.equal(parseTrainInput({ ...base, durationMinutes: 1441 }).ok, false);
  assert.equal(parseTrainInput(null).ok, false);
});

test("往路は到着が勤務開始より後なら遅れる分を返す", () => {
  assert.equal(lateByForOutbound(train, 525), 65);
  assert.equal(lateByForOutbound(train, 590), null);
});

test("復路は出発が勤務終了より前なら早い分を返す", () => {
  assert.equal(earlyByForReturn({ ...train, departMinutes: 1000 }, 1035), 35);
  assert.equal(earlyByForReturn({ ...train, departMinutes: 1040 }, 1035), null);
});

// --- デフォルトと詳細（issue #1371） ---

import { defaultTrain, trainFromYahooText } from "@/lib/work-sync/train";

const YAHOO = `草津(滋賀県) ⇒ 高槻
2026年8月28日(金)
20:58 ⇒ 21:46
------------------------------
所要時間 48分
運賃[IC優先] 750円
乗換 0回
------------------------------

■草津(滋賀県)
↓ 20:58〜21:21
↓ ＪＲ琵琶湖線 姫路行
↓ 4・5番線着
■高槻

[Yahoo!乗換案内]
https://transit.yahoo.co.jp/smartphone/app/`;

test("Yahoo!の経路テキストから時刻・名前・詳細を作る", () => {
  const result = trainFromYahooText(YAHOO);
  assert.ok(result);
  assert.equal(result.departMinutes, 20 * 60 + 58);
  assert.equal(result.durationMinutes, 48);
  assert.equal(result.label, "ＪＲ琵琶湖線 姫路行");
  assert.ok(result.note.includes("運賃[IC優先] 750円"));
  assert.ok(!result.note.includes("アプリ"));
  assert.equal(trainFromYahooText("関係ない文章"), null);
});

test("デフォルトと詳細を検証して受け取る", () => {
  const base = { origin: "自宅", destination: "門真", label: "のぞみ", departMinutes: 450, durationMinutes: 140 };
  const withDefault = parseTrainInput({ ...base, isDefault: true, note: " 詳細 " });
  assert.ok(withDefault.ok);
  assert.equal(withDefault.train.isDefault, true);
  assert.equal(withDefault.train.note, "詳細");
  const plain = parseTrainInput(base);
  assert.ok(plain.ok);
  assert.equal(plain.train.isDefault, false);
  assert.equal(plain.train.note, null);
  assert.equal(parseTrainInput({ ...base, note: "あ".repeat(4001) }).ok, false);
});

test("デフォルトが複数あっても出発時刻順の先頭に決まる", () => {
  const a = { ...train, id: "a", departMinutes: 500, isDefault: true };
  const b = { ...train, id: "b", departMinutes: 450, isDefault: true };
  const c = { ...train, id: "c", departMinutes: 400 };
  assert.equal(defaultTrain([a, b, c])?.id, "b");
  assert.equal(defaultTrain([c]), null);
});

import { trainFromTravel } from "@/lib/work-sync/train";

test("trainFromTravel: 移動から電車の登録値を作る（キーは渡した生の場所名・時刻は設定タイムゾーン）", () => {
  const detail = "■高槻市(大阪府)\n｜ 06:32発\n↓ ＪＲ京都線 普通 東西線直通\n｜ 06:49着\n▼大日(大阪府)";
  const result = trainFromTravel(
    { start: "2026-11-17T21:32:00Z", end: "2026-11-17T21:49:00Z", title: "自宅 → 門真", routeDetail: detail, note: null },
    { origin: "自宅", destination: "門真" },
    "Asia/Tokyo",
  );
  assert.ok(result);
  assert.equal(result.origin, "自宅");
  assert.equal(result.destination, "門真");
  assert.equal(result.departMinutes, 6 * 60 + 32);
  assert.equal(result.durationMinutes, 17);
  assert.equal(result.label, "ＪＲ京都線 普通 東西線直通");
});

test("trainFromTravel: 所要時間が読めなければ null", () => {
  const result = trainFromTravel(
    { start: "2026-11-17T21:32:00Z", end: "2026-11-17T21:32:00Z", title: "t", routeDetail: null, note: null },
    { origin: "自宅", destination: "門真" },
    "Asia/Tokyo",
  );
  assert.equal(result, null);
});

import { trainFromSharedRoute } from "@/lib/work-sync/train";

test("trainFromSharedRoute: 共有の経路の詳細から電車そのものの発着を読む（徒歩の注記は外す・issue #1716）", () => {
  const detail = YAHOO.split("[Yahoo!乗換案内]")[0].trim();
  const withWalk = `${detail}\n\n電車の発着 20:58〜21:46 ／ 徒歩 前5分・後10分を含む`;
  for (const text of [detail, withWalk]) {
    const result = trainFromSharedRoute(text);
    assert.ok(result);
    assert.equal(result.departMinutes, 20 * 60 + 58);
    assert.equal(result.durationMinutes, 48);
    assert.equal(result.label, "ＪＲ琵琶湖線 姫路行");
    assert.ok(!result.note.includes("徒歩 前5分"));
  }
  assert.equal(trainFromSharedRoute(""), null);
});

import { isCommuteRegistered } from "@/lib/work-sync/train";

// 06:38（JST）発・23分の移動
const commuteTravel = {
  start: "2026-11-29T21:38:00.000Z",
  end: "2026-11-29T22:01:00.000Z",
  title: "高槻市駅 → 大日",
  routeDetail: null,
  note: null,
  mode: "PUBLIC_TRANSIT",
};
const withStops = { ...commuteTravel, routeDetail: "■高槻市\n↓ 06:38〜06:47\n↓ 阪急京都本線 大阪梅田行\n■南茨木\n↓ 06:51〜07:01\n↓ 大阪モノレール 門真市行\n■大日" };

test("isCommuteRegistered: 出発時刻と所要時間が同じ電車があれば登録済み", () => {
  const registered = { trains: [{ departMinutes: 398, durationMinutes: 23 }], routes: [] };
  assert.equal(isCommuteRegistered(commuteTravel, registered, "Asia/Tokyo"), true);
  assert.equal(isCommuteRegistered(withStops, registered, "Asia/Tokyo"), true);
});

test("isCommuteRegistered: 別の時刻の電車だけなら未登録", () => {
  const registered = { trains: [{ departMinutes: 410, durationMinutes: 23 }], routes: [] };
  assert.equal(isCommuteRegistered(commuteTravel, registered, "Asia/Tokyo"), false);
});

test("isCommuteRegistered: 途中駅の無い移動は、同じ方法・分数の既定の移動時間でも登録済み", () => {
  const registered = { trains: [], routes: [{ mode: "PUBLIC_TRANSIT", minutes: 23 }] };
  assert.equal(isCommuteRegistered(commuteTravel, registered, "Asia/Tokyo"), true);
  assert.equal(isCommuteRegistered({ ...commuteTravel, mode: "CAR" }, registered, "Asia/Tokyo"), false);
  assert.equal(isCommuteRegistered(withStops, registered, "Asia/Tokyo"), false);
});
