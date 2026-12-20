import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveYahooPlace } from "@/lib/yahoo-transit-link";
import type { PlaceItem } from "@/services/notion/places";

const home: PlaceItem = {
  id: "home",
  name: "自宅",
  address: "福岡県青葉市出丸町3-36",
  tags: [],
  coordinates: { lat: 36.12, lng: 138.65 },
  station: "青葉駅",
  stationMinutes: 20,
  stations: [
    { name: "青葉駅", minutes: 20 },
    { name: "青葉市駅", minutes: 15 },
  ],
};

describe("resolveYahooPlace（複数の最寄り駅・issue #1607）", () => {
  it("省略時は先頭（優先）の駅名で、駅を外して渡す", () => {
    assert.deepEqual(resolveYahooPlace("自宅", [home]), { name: "青葉", query: "青葉", coordinates: null });
  });
  it("選んだ駅で探す", () => {
    assert.deepEqual(resolveYahooPlace("自宅", [home], "青葉市駅"), {
      name: "青葉市",
      query: "青葉市",
      coordinates: null,
    });
  });
  it("地点で探す（null）は座標と住所", () => {
    assert.deepEqual(resolveYahooPlace("自宅", [home], null), {
      name: "自宅",
      query: "福岡県青葉市出丸町3-36",
      coordinates: { lat: 36.12, lng: 138.65 },
    });
  });
  it("stations を持たない古い値は station を使う", () => {
    const legacy = { ...home, stations: undefined };
    assert.equal(resolveYahooPlace("自宅", [legacy])?.query, "青葉");
  });
});
