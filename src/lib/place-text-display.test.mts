import assert from "node:assert/strict";
import test from "node:test";

import { splitPlaceForDisplay } from "@/lib/place-text";

test("名前と住所を分ける", () => {
  assert.deepEqual(splitPlaceForDisplay("自宅 〒000-0002 福岡県青葉市xx"), {
    name: "自宅",
    address: "〒000-0002 福岡県青葉市xx",
  });
  assert.deepEqual(splitPlaceForDisplay("さくらクリニック 楓町院 福岡県架空市北区1-1"), {
    name: "さくらクリニック 楓町院",
    address: "福岡県架空市北区1-1",
  });
});

test("住所が読めない値は分けない", () => {
  assert.deepEqual(splitPlaceForDisplay("楓町タワー"), { name: "楓町タワー", address: "" });
  assert.deepEqual(splitPlaceForDisplay("福岡県架空市北区1-1"), { name: "福岡県架空市北区1-1", address: "" });
});
