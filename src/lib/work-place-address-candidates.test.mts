import assert from "node:assert/strict";
import { test } from "node:test";

import { addressCandidates } from "@/lib/work-place-address-candidates";

const place = (id: string, name: string, address: string | null) => ({
  id,
  name,
  address,
  tags: [],
  coordinates: null,
  station: null,
});

test("住所のある場所だけを、住所の重複と対象自身を除いて返す", () => {
  const result = addressCandidates(
    [
      place("1", "本社", "福岡県架空市北区楓町1-1-1"),
      place("2", "本社ビル", "福岡県架空市北区楓町1-1-1"),
      place("3", "自宅", null),
      place("4", "別館", "福岡県架空市南区若松町2-3-4"),
      place("5", "対象", "福岡県架空市東区浜町5-6"),
    ],
    "対象",
  );
  assert.deepEqual(
    result.map((item) => item.id),
    ["1", "4"],
  );
});
