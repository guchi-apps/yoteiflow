import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_TRAVEL_NOTE_LENGTH,
  mergeWorkTravelNote,
  planTravelNote,
  userMemoOfWorkTravel,
} from "@/lib/travel-note";
import { GENERATED_NOTE } from "@/lib/work-generated-note";

const route = "■高槻市\n↓ 阪急京都線\n■淡路\n↓ 阪急千里線\n■天神橋筋六丁目";
const empty = { note: null, routeDetail: null };

test("勤務同期: 固定文だけ・空なら利用者のメモは無い", () => {
  assert.equal(userMemoOfWorkTravel(GENERATED_NOTE), "");
  assert.equal(userMemoOfWorkTravel(null), "");
  assert.equal(mergeWorkTravelNote(null), GENERATED_NOTE);
});

test("勤務同期: 追記・置き換えたメモは残り、書いたままにする", () => {
  const appended = `${GENERATED_NOTE}\n座席 12A`;
  assert.equal(userMemoOfWorkTravel(appended), "座席 12A");
  assert.equal(mergeWorkTravelNote(appended), appended);
  const above = `座席 12A\n${GENERATED_NOTE}`;
  assert.equal(mergeWorkTravelNote(above), above);
  // 固定文を消して直したメモも残し、固定文を戻す。
  assert.equal(mergeWorkTravelNote("座席 12A"), `${GENERATED_NOTE}\n座席 12A`);
});

test("勤務同期: 旧形式の経路全文は、同期が書いた文と一致するときだけ捨てる", () => {
  const legacy = `${route}\n\n${GENERATED_NOTE}`;
  assert.equal(userMemoOfWorkTravel(legacy, [route]), "");
  assert.equal(mergeWorkTravelNote(legacy, [route]), GENERATED_NOTE);
  assert.equal(mergeWorkTravelNote(`${legacy}\n座席 12A`, [route]), `${GENERATED_NOTE}\n座席 12A`);
  // 利用者が経路の前後へ書き足していれば残す。
  assert.equal(userMemoOfWorkTravel(`予約 X1\n${legacy}`, [route]), `予約 X1\n${route}`);
});

test("追記は改行区切りで末尾へ足す", () => {
  const added = planTravelNote({ note: "NH22\n", routeDetail: null }, { mode: "append", text: " 座席 12A " });
  assert.deepEqual(added, { ok: true, note: "NH22\n座席 12A" });
  assert.deepEqual(planTravelNote(empty, { mode: "append", text: "座席" }), { ok: true, note: "座席" });
});

test("置き換え・消去で固定文の行は残る", () => {
  const current = { note: `${GENERATED_NOTE}\n古い`, routeDetail: null };
  assert.deepEqual(planTravelNote(current, { mode: "replace", text: "新しい" }), {
    ok: true,
    note: `${GENERATED_NOTE}\n新しい`,
  });
  assert.deepEqual(planTravelNote(current, { mode: "replace", text: "" }), { ok: true, note: GENERATED_NOTE });
  // 固定文の無い移動には足さない。
  assert.deepEqual(planTravelNote({ note: "古い", routeDetail: null }, { mode: "replace", text: "" }), {
    ok: true,
    note: "",
  });
});

test("旧データのメモ内の経路は、置き換えると経路の詳細へ移る（追記では動かさない）", () => {
  const current = { note: route, routeDetail: null };
  assert.deepEqual(planTravelNote(current, { mode: "replace", text: "座席" }), {
    ok: true,
    note: "座席",
    routeDetail: route,
  });
  assert.deepEqual(planTravelNote(current, { mode: "append", text: "座席" }), {
    ok: true,
    note: `${route}\n座席`,
  });
  assert.deepEqual(planTravelNote({ note: route, routeDetail: "別の経路" }, { mode: "replace", text: "" }), {
    ok: true,
    note: "",
  });
});

test("結合後が上限を超えたら断る", () => {
  const full = { note: "a".repeat(MAX_TRAVEL_NOTE_LENGTH - 2), routeDetail: null };
  assert.equal(planTravelNote(full, { mode: "append", text: "b" }).ok, true);
  assert.deepEqual(planTravelNote(full, { mode: "append", text: "bb" }), { ok: false, error: "note_too_long" });
});
