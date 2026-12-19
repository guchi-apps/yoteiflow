import assert from "node:assert/strict";
import test from "node:test";

import { parseYahooRouteView, yahooRouteRows } from "@/lib/yahoo-route-view";

const SAMPLE = `若葉(架空県) ⇒ 青葉
2026年8月28日(金)
20:58 ⇒ 21:46
------------------------------
所要時間 48分
運賃[IC優先] 750円
乗換 1回
距離 43.8 km
------------------------------

■若葉(架空県)
↓ 20:58〜21:21
↓ ＪＲ湖岸線 港町行
↓ 4・5番線着
▼[乗換不要] 白樺
↓ 21:24〜21:46
↓ ＪＲ丘陵線 港町行
■青葉
---

電車の発着 20:58〜21:46 ／ 徒歩 前5分・後10分を含む

[Yahoo!乗換案内]
↓ アプリのダウンロードはこちらから`;

test("要約・駅・区間を読む", () => {
  const view = parseYahooRouteView(SAMPLE);
  assert.ok(view);
  assert.deepEqual(
    [view.departTime, view.arriveTime, view.minutes, view.transfers, view.fare, view.distance],
    ["20:58", "21:46", 48, 1, "750円", "43.8 km"],
  );
  assert.equal(view.walkNote, "徒歩 前5分・後10分を含む");
  assert.deepEqual(view.stations.map((s) => [s.name, s.tag, s.arriveTime, s.departTime]), [
    ["若葉", null, null, "20:58"],
    ["白樺", "乗換不要", "21:21", "21:24"],
    ["青葉", null, "21:46", null],
  ]);
  assert.deepEqual(view.legs[0], {
    names: ["ＪＲ湖岸線 港町行"],
    platforms: ["4・5番線着"],
    extras: [],
    walk: false,
    minutes: 23,
  });
  assert.deepEqual(view.notes, []);
});

test("「｜ 発／着」の形と徒歩の区間を読み、概要が無ければ区間から補う", () => {
  const view = parseYahooRouteView("■青葉市(福岡県)\n｜ 23:50発\n↓ ＪＲ丘陵線 普通\n｜ 00:05着\n▼桜台\n↓ 徒歩\n■本社");
  assert.ok(view);
  assert.deepEqual([view.departTime, view.minutes, view.arriveTime], ["23:50", null, null]);
  assert.equal(view.legs[0].minutes, 15);
  assert.equal(view.legs[1].walk, true);
  assert.equal(view.stations[1].arriveTime, "00:05");
});

test("読み取らない行は捨てずに残す", () => {
  const view = parseYahooRouteView("※IC優先\n■A\n↓ 10:00〜10:10\n階段付近が便利\n■B\n持ち物: 傘");
  assert.ok(view);
  assert.deepEqual(view.legs[0].extras, ["階段付近が便利"]);
  assert.deepEqual(view.notes, ["※IC優先", "持ち物: 傘"]);
});

const WALK_TRANSFER = (to: string) => `■緑丘市
↓ 19:03〜19:16
↓ 中央モノレール 海辺空港行
▼南柳原(中央モノレール)
↓ 19:18〜19:20
↓ 徒歩
▼${to}
↓ 19:22〜19:29
↓ 西部本線準急 港町行
■青葉市`;

test("徒歩を挟む乗換は、降りてから次の発車までを1段にまとめる", () => {
  const view = parseYahooRouteView(WALK_TRANSFER("南柳原(西部線)"));
  assert.ok(view);
  const rows = yahooRouteRows(view);
  assert.deepEqual(rows.map((row) => [row.station.name, row.legIndex, row.leg?.walk ?? null]), [
    ["緑丘市", 0, false],
    ["南柳原", 2, false],
    ["青葉市", 3, null],
  ]);
  assert.deepEqual(rows[1].transfer, {
    names: ["南柳原"],
    arriveTime: "19:16",
    departTime: "19:22",
    minutes: 6,
    walkMinutes: 2,
    waitMinutes: 4,
    walkLines: [],
    restartLineIndex: view.stations[1].lineIndex,
  });
});

test("乗換の前後で駅名が違えば両方を残し、再検索は乗り換え先の駅にする", () => {
  const view = parseYahooRouteView(WALK_TRANSFER("南柳原東"));
  assert.ok(view);
  const transfer = yahooRouteRows(view)[1].transfer;
  assert.deepEqual(transfer?.names, ["南柳原", "南柳原東"]);
  assert.equal(transfer?.restartLineIndex, view.stations[2].lineIndex);
});

test("出発地・到着地の徒歩と、時刻が読めない乗換はまとめない", () => {
  const door = parseYahooRouteView("■自宅\n↓ 10:00〜10:05\n↓ 徒歩\n▼A\n↓ 10:07〜10:20\n↓ 普通\n▼B\n↓ 10:20〜10:25\n↓ 徒歩\n■会社");
  const untimed = parseYahooRouteView("■A\n↓ 普通\n▼B\n↓ 徒歩\n▼C\n↓ 10:20〜10:30\n■D");
  for (const view of [door, untimed]) {
    assert.ok(view);
    const rows = yahooRouteRows(view);
    assert.equal(rows.length, view.stations.length);
    assert.ok(rows.every((row) => row.transfer === null));
  }
});

test("徒歩の分数が読めない乗換は、合計だけを出す", () => {
  const view = parseYahooRouteView("■A\n↓ 10:00〜10:10\n▼B\n↓ 徒歩\n▼C\n↓ 10:20〜10:30\n■D");
  assert.ok(view);
  const transfer = yahooRouteRows(view)[1].transfer;
  assert.deepEqual([transfer?.minutes, transfer?.walkMinutes, transfer?.waitMinutes], [10, null, null]);
});

test("経路でない文章・駅の印だけの手書きメモは null", () => {
  assert.equal(parseYahooRouteView("持ち物を確認する"), null);
  assert.equal(parseYahooRouteView("■買うもの\n牛乳\n■やること"), null);
});
