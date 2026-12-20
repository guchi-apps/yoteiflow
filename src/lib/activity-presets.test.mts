import assert from "node:assert/strict";
import test from "node:test";

import { selectDisplayPresets } from "@/lib/activity-presets";

const row = (name: string, lastUsedAt: string | null, sortOrder = 0) => ({
  name,
  lastUsedAt: lastUsedAt ? new Date(lastUsedAt) : null,
  sortOrder,
  createdAt: new Date("2026-01-01T00:00:00Z"),
});

test("固定4件を定義順に置き、その後ろに直近の5件を新しい順で並べる", () => {
  const rows = [
    row("読書", "2026-01-03T00:00:00Z"),
    row("移動", null),
    row("料理", "2026-01-01T00:00:00Z"),
    row("風呂", "2026-01-09T00:00:00Z"),
    row("散歩", "2026-01-02T00:00:00Z"),
    row("仕事", null),
    row("家事", "2026-01-06T00:00:00Z"),
    row("睡眠", null),
    row("外出", "2026-01-05T00:00:00Z"),
    row("掃除", "2026-01-04T00:00:00Z"),
  ];

  assert.deepEqual(
    selectDisplayPresets(rows).map((item) => item.name),
    ["睡眠", "仕事", "風呂", "移動", "家事", "外出", "掃除", "読書", "散歩"],
  );
});

test("使った日時が無い項目は、使ったものの後ろに並び順で続ける", () => {
  const rows = [row("遊び", null, 4), row("家事", null, 2), row("読書", "2026-01-01T00:00:00Z", 9)];

  assert.deepEqual(
    selectDisplayPresets(rows).map((item) => item.name),
    ["読書", "家事", "遊び"],
  );
});
