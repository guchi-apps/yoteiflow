import assert from "node:assert/strict";
import test from "node:test";

import { buildLiveActivityPayload } from "@/lib/live-activity/payload";
import {
  buildLiveActivityTransit,
  fitLiveActivityTransit,
  joinLiveActivityTransit,
  MAX_RIDES,
  MAX_TRANSIT_JSON_BYTES,
} from "@/lib/live-activity/transit";

const ROUTE = `草津(滋賀県) ⇒ 高槻
2026年8月28日(金)
20:58 ⇒ 21:46
------------------------------
所要時間 48分
乗換 1回
------------------------------

■草津(滋賀県)
↓ 20:58〜21:21
↓ ＪＲ琵琶湖線 姫路行
▼[乗換不要] 京都
↓ 21:24〜21:46
↓ ＪＲ京都線 姫路行
■高槻
`;

const DEPART_AT = new Date("2026-08-28T11:50:00.000Z"); // 20:50 JST

/** 京都で乗り換える経路（直通の注記なし）。 */
const TRANSFER_ROUTE = ROUTE.replace("▼[乗換不要] 京都", "▼京都");

test("[乗換不要]の駅は降車駅にせず、1つの乗車にまとめる", () => {
  const transit = buildLiveActivityTransit(ROUTE, DEPART_AT, "Asia/Tokyo");
  assert.ok(transit);
  assert.deepEqual(
    transit.rides.map((r) => [r.from, r.to, r.dep, r.arr]),
    [["草津", "高槻", Date.parse("2026-08-28T20:58:00+09:00") / 1000, Date.parse("2026-08-28T21:46:00+09:00") / 1000]],
  );
  assert.equal(transit.rides[0].line, "ＪＲ琵琶湖線 姫路行");
});

test("乗る区間を時刻順に作り、時刻はUnix秒（Asia/Tokyo）", () => {
  const transit = buildLiveActivityTransit(TRANSFER_ROUTE, DEPART_AT, "Asia/Tokyo");
  assert.ok(transit);
  assert.equal(transit.rides.length, 2);
  assert.deepEqual(
    transit.rides.map((r) => [r.from, r.to, r.dep, r.arr]),
    [
      ["草津", "京都", Date.parse("2026-08-28T20:58:00+09:00") / 1000, Date.parse("2026-08-28T21:21:00+09:00") / 1000],
      ["京都", "高槻", Date.parse("2026-08-28T21:24:00+09:00") / 1000, Date.parse("2026-08-28T21:46:00+09:00") / 1000],
    ],
  );
  assert.equal(transit.rides[0].line, "ＪＲ琵琶湖線 姫路行");
});

test("日をまたぐ経路は翌日へ繰り上げる", () => {
  const route = TRANSFER_ROUTE.replace("20:58〜21:21", "23:40〜23:58").replace("21:24〜21:46", "00:05〜00:20");
  const transit = buildLiveActivityTransit(route, new Date("2026-08-28T14:30:00.000Z"), "Asia/Tokyo");
  assert.ok(transit);
  assert.equal(transit.rides[1].dep, Date.parse("2026-08-29T00:05:00+09:00") / 1000);
  assert.equal(transit.rides[1].arr, Date.parse("2026-08-29T00:20:00+09:00") / 1000);
});

test("経路が無い・読めないときはnull", () => {
  assert.equal(buildLiveActivityTransit(null, DEPART_AT, "Asia/Tokyo"), null);
  assert.equal(buildLiveActivityTransit("メモです", DEPART_AT, "Asia/Tokyo"), null);
});

test("乗る区間は最大件数に絞り、本文は4KBに収まる", () => {
  let route = "A ⇒ B\n20:00 ⇒ 23:00\n\n■" + "あ".repeat(30) + "\n";
  for (let i = 0; i < 12; i += 1) {
    const h = 20 + Math.floor(i / 4);
    const m = (i % 4) * 15;
    const t = `${h}:${String(m).padStart(2, "0")}`;
    const u = `${h}:${String(m + 10).padStart(2, "0")}`;
    route += `↓ ${t}〜${u}\n↓ ${"路線".repeat(20)} 行\n▼${"駅".repeat(30)}${i}\n`;
  }
  route += "■終点\n";
  const transit = buildLiveActivityTransit(route, new Date("2026-08-28T10:00:00.000Z"), "Asia/Tokyo");
  assert.ok(transit);
  assert.ok(transit.rides.length <= MAX_RIDES);
  const payload = buildLiveActivityPayload(
    "start",
    { title: "移動", startedAt: "2026-08-28T11:00:00.000Z" },
    1,
    transit,
  );
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 4096);
});

test("経路が無ければContentStateにtransitを含めない", () => {
  const payload = buildLiveActivityPayload(
    "update",
    { title: "仕事", startedAt: "2026-08-28T11:00:00.000Z" },
    1,
    null,
  ) as { aps: { "content-state": object } };
  assert.equal("transit" in payload.aps["content-state"], false);
});

test("番線は発車側だけを載せ、着だけの行や長すぎる表記は載せない", () => {
  const route = TRANSFER_ROUTE.replace("↓ ＪＲ琵琶湖線 姫路行", "↓ ＪＲ琵琶湖線 姫路行\n↓ 3・4番線発 → 2番線着").replace(
    "↓ ＪＲ京都線 姫路行",
    "↓ ＪＲ京都線 姫路行\n↓ 4・5番線着",
  );
  const transit = buildLiveActivityTransit(route, DEPART_AT, "Asia/Tokyo");
  assert.ok(transit);
  assert.deepEqual(
    transit.rides.map((r) => r.platform),
    ["3・4番線", undefined],
  );
  const long = buildLiveActivityTransit(route.replace("3・4番線発", "地下中央ホーム1番線発"), DEPART_AT, "Asia/Tokyo");
  assert.equal(long?.rides[0].platform, undefined);
});

test("最大の区間数・最大の字数でも番線を載せたまま上限に収まる", () => {
  const rides = Array.from({ length: MAX_RIDES }, () => ({
    from: "駅".repeat(12),
    to: "駅".repeat(12),
    line: "線".repeat(16),
    platform: "番".repeat(8),
    dep: 1_796_940_000,
    arr: 1_796_940_600,
  }));
  const fitted = fitLiveActivityTransit(rides);
  assert.ok(fitted?.rides[0].platform);
  assert.ok(Buffer.byteLength(JSON.stringify(fitted)) <= MAX_TRANSIT_JSON_BYTES);
});

test("上限を超えるときは番線を先に落とし、経路は残す", () => {
  const ride = { from: "A", to: "B", platform: "x".repeat(400), dep: 1, arr: 2 };
  const fitted = fitLiveActivityTransit(Array.from({ length: MAX_RIDES }, () => ride));
  assert.equal(fitted?.rides.length, MAX_RIDES);
  assert.equal(fitted?.rides[0].platform, undefined);
});

const ride = (from: string, to: string, dep: number, arr: number) => ({ from, to, dep, arr });

test("続きの移動の区間をつなぎ、前の移動は到着時刻より後の区間を落とす", () => {
  const joined = joinLiveActivityTransit(
    [
      {
        transit: { rides: [ride("甲", "乙", 100, 200), ride("乙", "丙", 210, 300)] },
        arriveAt: new Date(200_000),
      },
      { transit: { rides: [ride("乙", "丁", 230, 400)] }, arriveAt: new Date(400_000) },
    ],
    0,
  );
  assert.deepEqual(
    joined?.rides.map((r) => r.to),
    ["乙", "丁"],
  );
});

test("8件を超えるときは到着済みの区間から落とす", () => {
  const rides = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => ride("甲", "乙", start + i * 10, start + i * 10 + 5));
  const joined = joinLiveActivityTransit(
    [
      { transit: { rides: rides(0, 6) }, arriveAt: new Date(60_000) },
      { transit: { rides: rides(100, 4) }, arriveAt: new Date(200_000) },
    ],
    30,
  );
  assert.equal(joined?.rides.length, MAX_RIDES);
  assert.equal(joined?.rides[0].dep, 20);
});

test("経路がどれにも無ければ null", () => {
  assert.equal(joinLiveActivityTransit([{ transit: null, arriveAt: new Date(0) }], 0), null);
});
