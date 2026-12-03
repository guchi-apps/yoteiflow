import assert from "node:assert/strict";
import test from "node:test";

import {
  applyOverride,
  checkForm,
  defaultForm,
  modeChange,
  describePlan,
  rebase,
  resolveKey,
  missingTrainLegs,
  trainMissing,
  trainsFor,
  withDefaultTrains,
  trainWarnings,
  type SyncConfig,
  type SyncField,
} from "@/lib/work-sync/form";

const config: SyncConfig = {
  enabled: true,
  startMinutes: 525,
  endMinutes: 1035,
  lunchStartMinutes: 720,
  lunchEndMinutes: 780,
  remotePlaces: ["在宅"],
  homeOrigin: "自宅",
  defaults: [
    { key: "栗東", isTrip: false, workEnabled: true, startMinutes: 540, endMinutes: 1080, outboundEnabled: true, returnEnabled: true },
    { key: "門真", isTrip: true, workEnabled: true, startMinutes: null, endMinutes: null, outboundEnabled: true, returnEnabled: false },
  ],
  routes: [
    { origin: "自宅", destination: "栗東", minutes: 60 },
    { origin: "栗東", destination: "自宅", minutes: 70 },
  ],
  override: null,
};
const ctx = (key: string, isTrip = false, annualLeave: string | null = null) => ({ key, isTrip, annualLeave });

test("勤務先ごとの時刻・往復の所要時間を既定として引く", () => {
  const form = defaultForm(config, ctx("栗東"));
  assert.deepEqual([form.start, form.end, form.outMinutes, form.backMinutes], ["09:00", "18:00", "60", "70"]);
  assert.equal(defaultForm(config, ctx("門真", true)).backEnabled, false);
});

test("未設定の勤務先は共通設定で始め、所要時間は推測せず空にする", () => {
  const form = defaultForm(config, ctx("新宿"));
  assert.deepEqual([form.start, form.end, form.outMinutes], ["08:45", "17:15", ""]);
});

test("記録で保存した指定が既定より優先される", () => {
  const form = applyOverride(defaultForm(config, ctx("栗東")), {
    startMinutes: 600,
    endMinutes: 900,
    outbound: { enabled: false, minutes: null },
  });
  assert.equal(form.start, "10:00");
  assert.equal(form.outEnabled, false);
  assert.equal(form.backMinutes, "70");
});

test("勤務先を変えても手で変えた項目は残し、残した項目を知らせる", () => {
  const current = { ...defaultForm(config, ctx("栗東")), start: "10:00" };
  const { form, kept } = rebase(current, new Set<SyncField>(["start"]), defaultForm(config, ctx("新宿")));
  assert.equal(form.start, "10:00");
  assert.equal(form.end, "17:15");
  assert.deepEqual(kept, ["start"]);
});

test("反映ONの移動に所要時間が無ければ項目を示して断り、OFFなら要求しない", () => {
  const form = defaultForm(config, ctx("新宿"));
  const result = checkForm(form, config, ctx("新宿"), { fullDayOff: false });
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.message : "", /往路/);

  const off = checkForm({ ...form, outEnabled: false, backEnabled: false }, config, ctx("新宿"), { fullDayOff: false });
  assert.equal(off.ok, true);
});

test("全部OFFなら時刻が空でも保存でき、在宅は移動の指定を送らない", () => {
  const allOff = { ...defaultForm(config, ctx("栗東")), workEnabled: false, outEnabled: false, backEnabled: false, start: "", end: "" };
  assert.equal(checkForm(allOff, config, ctx("栗東"), { fullDayOff: false }).ok, true);
  const remote = checkForm(defaultForm(config, ctx("在宅")), config, ctx("在宅"), { fullDayOff: false });
  assert.ok(remote.ok && remote.payload.outbound === undefined);
});

test("終了が開始以前ならエラー", () => {
  const form = { ...defaultForm(config, ctx("栗東")), end: "08:00" };
  assert.equal(checkForm(form, config, ctx("栗東"), { fullDayOff: false }).ok, false);
});

test("年休（全休）は何も送らない", () => {
  const result = checkForm(defaultForm(config, ctx("栗東")), config, ctx("栗東"), { fullDayOff: true });
  assert.deepEqual(result.ok && result.payload, {});
});

test("確認用の文面は反映ONの項目だけで、期間では往路は初日・復路は最終日", () => {
  const form = { ...defaultForm(config, ctx("栗東")), backEnabled: false };
  const lines = describePlan(form, config, ctx("栗東"), { startDate: "2026-10-05", endDate: "2026-10-07" });
  assert.deepEqual(lines, ["勤務予定 09:00–18:00（期間の各日）", "往路 08:00–09:00（2026-10-05）"]);
});

test("名前と住所が続く行き先から勤務先名を当てる", () => {
  assert.equal(resolveKey("門真 大阪府門真市1-1", ["門真", "栗東"]), "門真");
  assert.equal(resolveKey("大阪", ["門真"]), "大阪");
});

// --- よく使う電車（issue #1347） ---

const trainConfig: SyncConfig = {
  ...config,
  trains: [
    { id: "o2", origin: "自宅", destination: "門真", label: "のぞみ", departMinutes: 483, durationMinutes: 140, isDefault: false, note: null },
    { id: "o1", origin: "自宅", destination: "門真", label: "のぞみ", departMinutes: 450, durationMinutes: 140, isDefault: false, note: null },
    { id: "b1", origin: "門真", destination: "自宅", label: "のぞみ", departMinutes: 1040, durationMinutes: 140, isDefault: false, note: null },
  ],
};
const dates = { startDate: "2026-10-05", endDate: "2026-10-05" };

test("電車は往路・復路で区間が合うものだけを出発時刻順に出す", () => {
  assert.deepEqual(trainsFor(trainConfig, ctx("門真", true), "out").map((t) => t.id), ["o1", "o2"]);
  assert.deepEqual(trainsFor(trainConfig, ctx("門真", true), "back").map((t) => t.id), ["b1"]);
  assert.deepEqual(trainsFor(trainConfig, ctx("栗東"), "out"), []);
});

test("電車を選んだ送信内容は所要時間を持たず trainId を持つ", () => {
  const form = { ...defaultForm(trainConfig, ctx("門真", true)), outTrainId: "o1" };
  const result = checkForm(form, trainConfig, ctx("門真", true), { fullDayOff: false });
  assert.ok(result.ok);
  assert.deepEqual(result.payload.outbound, { enabled: true, minutes: null, trainId: "o1" });
});

test("選んだ電車が見つからなくても保存は止めず、指定を残して要確認に挙げる（issue #1759）", () => {
  const form = { ...defaultForm(trainConfig, ctx("門真", true)), outTrainId: "gone" };
  assert.equal(trainMissing(trainConfig, ctx("門真", true), "out", "gone"), true);
  const result = checkForm(form, trainConfig, ctx("門真", true), { fullDayOff: false });
  assert.ok(result.ok);
  assert.deepEqual(result.payload.outbound, { enabled: true, minutes: null, trainId: "gone" });
  assert.deepEqual(missingTrainLegs(form, trainConfig, ctx("門真", true)), ["out"]);
  const lines = describePlan(form, trainConfig, ctx("門真", true), dates);
  assert.ok(lines.includes("往路：今の移動のまま（電車が見つからないため）"));
});

test("反映オフ・公共交通以外の見つからない電車は要確認にしない", () => {
  const base = defaultForm(trainConfig, ctx("門真", true));
  assert.deepEqual(missingTrainLegs({ ...base, outTrainId: "gone", outEnabled: false }, trainConfig, ctx("門真", true)), []);
  assert.deepEqual(missingTrainLegs({ ...base, outTrainId: "gone", outMode: "CAR" }, trainConfig, ctx("門真", true)), []);
  assert.deepEqual(missingTrainLegs({ ...base, outTrainId: "o1" }, trainConfig, ctx("門真", true)), []);
});

test("保存した電車は既定の上に重なり、確認文面に電車の時刻が出る", () => {
  const base = defaultForm(trainConfig, ctx("門真", true));
  const form = applyOverride(base, { outbound: { trainId: "o1" } });
  assert.equal(form.outTrainId, "o1");
  const lines = describePlan(form, trainConfig, ctx("門真", true), dates);
  assert.ok(lines.some((line) => line.startsWith("往路 07:30–09:50（のぞみ）")));
});

test("往路の電車が勤務開始に間に合わないときだけ警告する（勤務開始 10:00）", () => {
  const base = { ...defaultForm(trainConfig, ctx("門真", true)), start: "10:00", end: "18:00" };
  const late = trainWarnings({ ...base, outTrainId: "o2" }, trainConfig, ctx("門真", true), dates);
  assert.equal(late.length, 1);
  assert.ok(late[0].includes("間に合いません"));
  assert.deepEqual(trainWarnings({ ...base, outTrainId: "o1" }, trainConfig, ctx("門真", true), dates), []);
});

test("復路の電車が勤務終了より前に出るときは警告する", () => {
  const base = { ...defaultForm(trainConfig, ctx("門真", true)), start: "09:00", end: "18:00", backEnabled: true };
  const warnings = trainWarnings({ ...base, backTrainId: "b1" }, trainConfig, ctx("門真", true), dates);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes("勤務終了"));
});

// --- 新規の記録だけデフォルトの電車を選ぶ（issue #1371） ---

test("デフォルトの電車は新規の初期値で往路・復路とも選ばれ、既に選んだものは動かさない", () => {
  const cfg: SyncConfig = {
    ...trainConfig,
    trains: [
      { id: "o1", origin: "自宅", destination: "門真", label: "のぞみ", departMinutes: 450, durationMinutes: 140, isDefault: false, note: null },
      { id: "o2", origin: "自宅", destination: "門真", label: "こだま", departMinutes: 483, durationMinutes: 140, isDefault: true, note: null },
      { id: "b1", origin: "門真", destination: "自宅", label: "のぞみ", departMinutes: 1040, durationMinutes: 140, isDefault: true, note: null },
    ],
  };
  const base = defaultForm(cfg, ctx("門真", true));
  assert.equal(base.outTrainId, "");
  const seeded = withDefaultTrains(base, cfg, ctx("門真", true));
  assert.equal(seeded.outTrainId, "o2");
  assert.equal(seeded.backTrainId, ""); // 門真の既定は復路オフのため選ばない
  const both = { ...base, backEnabled: true };
  assert.equal(withDefaultTrains(both, cfg, ctx("門真", true)).backTrainId, "b1");
  assert.equal(withDefaultTrains({ ...base, outTrainId: "o1" }, cfg, ctx("門真", true)).outTrainId, "o1");
  assert.equal(withDefaultTrains({ ...base, outEnabled: false }, cfg, ctx("門真", true)).outTrainId, "");
  assert.equal(withDefaultTrains(base, cfg, ctx("栗東")).outTrainId, "");
});

const modeConfig: SyncConfig = {
  ...config,
  routes: [
    { origin: "自宅", destination: "栗東", minutes: 35, mode: "CAR", isDefault: false },
    { origin: "自宅", destination: "栗東", minutes: 60, mode: "PUBLIC_TRANSIT", isDefault: true },
    { origin: "栗東", destination: "自宅", minutes: 40, mode: "CAR", isDefault: true },
  ],
};

test("移動方法はデフォルトの行から始まり、方法を選ぶと登録済みの所要時間へ差し替わる（issue #1447）", () => {
  const form = defaultForm(modeConfig, ctx("栗東"));
  assert.deepEqual([form.outMode, form.outMinutes, form.backMode, form.backMinutes], ["PUBLIC_TRANSIT", "60", "CAR", "40"]);
  assert.deepEqual(modeChange(modeConfig, ctx("栗東"), "out", "CAR"), {
    outMode: "CAR",
    outMinutes: "35",
    outTrainId: "",
  });
  // 未登録の方法は所要時間を空にする（推測しない）。
  assert.equal(modeChange(modeConfig, ctx("栗東"), "out", "WALK").outMinutes, "");
  // 公共交通へ戻すと電車の選択は触らない。
  assert.equal("outTrainId" in modeChange(modeConfig, ctx("栗東"), "out", "PUBLIC_TRANSIT"), false);
});

test("方法つきの保存は mode を送り、古い応答（modeなし）は公共交通のデフォルトとして扱う（issue #1447）", () => {
  const form = { ...defaultForm(modeConfig, ctx("栗東")), ...modeChange(modeConfig, ctx("栗東"), "out", "CAR") };
  const check = checkForm(form, modeConfig, ctx("栗東"), { fullDayOff: false });
  assert.ok(check.ok);
  assert.deepEqual(check.payload.outbound, { enabled: true, minutes: 35, mode: "CAR" });
  const legacy = defaultForm(config, ctx("栗東"));
  assert.deepEqual([legacy.outMode, legacy.outMinutes], ["PUBLIC_TRANSIT", "60"]);
  // 保存した方法は既定の上に重なり、所要時間が無ければその方法の登録値を出す。
  const applied = applyOverride(defaultForm(modeConfig, ctx("栗東")), { outbound: { mode: "CAR" } }, modeConfig, ctx("栗東"));
  assert.deepEqual([applied.outMode, applied.outMinutes], ["CAR", "35"]);
});

// --- 勤務先を変えたら前の勤務先の区間の指定を持ち越さない（issue #1834） ---

const moveConfig: SyncConfig = {
  ...config,
  routes: [
    ...config.routes,
    { origin: "自宅", destination: "門真", minutes: 63 },
    { origin: "門真", destination: "自宅", minutes: 67 },
  ],
  trains: [
    { id: "r1", origin: "自宅", destination: "栗東", label: "新快速", departMinutes: 470, durationMinutes: 40, isDefault: true, note: null },
    { id: "k1", origin: "自宅", destination: "門真", label: "阪急", departMinutes: 406, durationMinutes: 23, isDefault: true, note: null },
  ],
};

test("勤務先を変えたときは、手で変えた所要時間・電車を残さず新しい勤務先の既定にする", () => {
  const current = { ...defaultForm(moveConfig, ctx("栗東")), outMinutes: "45", outTrainId: "r1", start: "10:00" };
  const next = withDefaultTrains(defaultForm(moveConfig, ctx("門真", true)), moveConfig, ctx("門真", true));
  const { form, kept } = rebase(current, new Set<SyncField>(["outMinutes", "outTrainId", "start"]), next, {
    placeChanged: true,
  });
  assert.equal(form.outTrainId, "k1");
  assert.equal(form.outMinutes, "63");
  assert.equal(form.start, "10:00");
  assert.deepEqual(kept, ["start"]);
});

test("前の勤務先向けの指定（印が違う）は、区間の項目を適用しない", () => {
  const override = {
    place: { key: "栗東", isTrip: false },
    startMinutes: 600,
    endMinutes: 1000,
    outbound: { enabled: true, minutes: 45, trainId: "r1" },
  };
  const form = applyOverride(defaultForm(moveConfig, ctx("門真", true)), override, moveConfig, ctx("門真", true));
  assert.equal(form.outTrainId, "");
  assert.equal(form.outMinutes, "63");
  assert.equal(form.start, "10:00");
  // 同じ勤務先（`名前 住所` で保存した印でも）なら適用する。
  const same = applyOverride(
    defaultForm(moveConfig, ctx("栗東")),
    { ...override, place: { key: "栗東 滋賀県栗東市", isTrip: false } },
    moveConfig,
    ctx("栗東"),
  );
  assert.equal(same.outTrainId, "r1");
});

test("保存する指定に、作ったときの勤務先の印を付ける", () => {
  const result = checkForm(defaultForm(moveConfig, ctx("門真", true)), moveConfig, ctx("門真", true), {
    fullDayOff: false,
  });
  assert.ok(result.ok);
  assert.deepEqual(result.ok && result.payload.place, { key: "門真", isTrip: true });
});
