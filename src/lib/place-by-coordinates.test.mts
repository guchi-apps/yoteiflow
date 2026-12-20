import assert from "node:assert/strict";
import test from "node:test";

import { placeTextForCoordinates } from "@/lib/place-by-coordinates";
import type { PlaceItem } from "@/services/notion/places";

const place = (name: string, lat: number, lng: number): PlaceItem =>
  ({ id: name, name, address: "福岡県柳原市1-1", coordinates: { lat, lng } }) as unknown as PlaceItem;

test("座標だけの地点は近くの登録済みの場所の名前へ直す", () => {
  const places = [place("会社", 36.5, 138.2), place("自宅", 36.1235, 138.6544)];
  assert.equal(placeTextForCoordinates("36.123456,138.654321", places), "自宅 福岡県柳原市1-1");
});

test("遠い場所・座標でない文字列は直さない", () => {
  assert.equal(placeTextForCoordinates("36.123456,138.654321", [place("会社", 36.5, 138.2)]), null);
  assert.equal(placeTextForCoordinates("自宅", [place("自宅", 36.1, 138.6)]), null);
});
