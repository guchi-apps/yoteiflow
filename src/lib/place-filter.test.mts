import assert from "node:assert/strict";
import { test } from "node:test";

import { filterPlaces } from "@/lib/place-filter";

const places = [
  { name: "カフェ楓町", address: "福岡県架空市北区", station: "楓町駅", tags: ["カフェ", "駅近"] },
  { name: "本社", address: "福岡県架空市中央区", station: null, tags: ["職場"] },
  { name: "実家", address: null, station: null, tags: [] },
];

test("条件が無ければ元の配列をそのまま返す", () => {
  assert.equal(filterPlaces(places, "  ", []), places);
});

test("タグは複数選ぶと いずれか を残す", () => {
  const names = filterPlaces(places, "", ["カフェ", "職場"]).map((p) => p.name);
  assert.deepEqual(names, ["カフェ楓町", "本社"]);
});

test("検索語とタグは掛け合わせる", () => {
  assert.deepEqual(filterPlaces(places, "楓町", ["職場"]), []);
  assert.deepEqual(
    filterPlaces(places, "楓町", ["駅近"]).map((p) => p.name),
    ["カフェ楓町"],
  );
});

test("タグを持たない場所はタグ選択中は出ない", () => {
  assert.deepEqual(filterPlaces(places, "", ["カフェ"]).map((p) => p.name), ["カフェ楓町"]);
});

test("検索語は最寄り駅にも当たる", () => {
  assert.deepEqual(filterPlaces(places, "楓町駅", []).map((p) => p.name), ["カフェ楓町"]);
});
