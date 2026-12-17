import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyDepartureTrain,
  pickDepartureTravel,
  readTrainTimes,
  suggestDepartureTrain,
  type DepartureTravel,
} from "@/lib/departure-train";
import type { WorkTrainItem } from "@/lib/work-sync/plan";

const TZ = "Asia/Tokyo";
const at = (time: string) => `2026-03-10T${time}:00+09:00`;
const ms = (time: string) => new Date(at(time)).getTime();

function train(id: string, departMinutes: number, note: string | null = null): WorkTrainItem {
  return { id, origin: "自宅", destination: "中央港", label: `電車${id}`, departMinutes, durationMinutes: 34, isDefault: false, note };
}

// 7:00・7:12・7:24 発
const trains = [train("a", 420), train("b", 432), train("c", 444)];

const travel: DepartureTravel = {
  id: "t1",
  mode: "PUBLIC_TRANSIT",
  departAt: at("07:12"),
  arriveAt: at("07:46"),
  origin: "さくら台駅",
  destination: "中央港駅",
  routeDetail: null,
  note: null,
};

const running = (time: string, travelId: string | null = "t1") => ({ title: "移動", startedAt: at(time), travelId });

const suggest = (time: string, extra: Partial<Parameters<typeof suggestDepartureTrain>[0]> = {}) =>
  suggestDepartureTrain({
    running: running(time),
    travel,
    trains,
    fallbackWalk: 10,
    timeZone: TZ,
    now: ms(time),
    ...extra,
  });

test("間に合わないときは次に乗れる登録電車を返す", () => {
  const result = suggest("07:06");
  assert.equal(result?.status, "late");
  assert.equal(result?.ready, ms("07:16"));
  assert.equal(result?.candidate?.train.id, "c");
});

test("予定どおり（秒のずれを含む）なら何も出さない", () => {
  assert.equal(suggest("07:02"), null);
  assert.equal(
    suggestDepartureTrain({
      running: { ...running("07:02"), startedAt: "2026-03-10T07:02:45+09:00" },
      travel,
      trains,
      fallbackWalk: 10,
      timeZone: TZ,
      now: ms("07:02"),
    }),
    null,
  );
});

test("早く出たときは前の電車を返す。少し早いだけなら出さない", () => {
  const result = suggest("06:46");
  assert.equal(result?.status, "early");
  assert.equal(result?.candidate?.train.id, "a");
  assert.equal(suggest("06:59"), null);
});

test("候補が無くても間に合わないことは返す", () => {
  const result = suggest("07:20", { trains: [trains[1]] });
  assert.equal(result?.status, "late");
  assert.equal(result?.candidate, null);
});

test("離れすぎた記録と、発車時刻の分からない移動は対象にしない", () => {
  assert.equal(suggest("11:00"), null);
  // 経路の詳細も一致する登録電車も無い（所要時間から逆算した移動）
  assert.equal(suggest("07:06", { trains: [] }), null);
  assert.equal(readTrainTimes(travel, [], TZ), null);
});

const route = ["■さくら台", "↓ 07:12〜07:46", "↓ 架空線 中央港行", "■中央港"].join("\n");

test("経路の詳細があれば発車を読み、移動に含まれる徒歩を優先する", () => {
  const walked = { ...travel, departAt: at("07:04"), arriveAt: at("07:51"), routeDetail: route };
  assert.deepEqual(readTrainTimes(walked, [], TZ), { depart: ms("07:12"), arrive: ms("07:46") });

  const result = suggestDepartureTrain({
    running: running("07:06"),
    travel: walked,
    trains,
    fallbackWalk: 30,
    timeZone: TZ,
    now: ms("07:06"),
  });
  assert.equal(result?.walkMinutes, 8);
  assert.equal(result?.candidate?.train.id, "c");
});

test("差し替えは詳細のある電車なら前後の徒歩を残し、無ければ電車の時刻にする", () => {
  const walked = { ...travel, departAt: at("07:04"), arriveAt: at("07:51"), routeDetail: route };
  const planned = { depart: ms("07:12"), arrive: ms("07:46") };
  const detailed = applyDepartureTrain(walked, planned, {
    train: train("c", 444, route),
    depart: ms("07:24"),
    arrive: ms("07:58"),
  });
  assert.equal(detailed.departAt, new Date(ms("07:16")).toISOString());
  assert.equal(detailed.arriveAt, new Date(ms("08:03")).toISOString());
  assert.equal(detailed.routeDetail, route);

  const plain = applyDepartureTrain(walked, planned, {
    train: trains[2],
    depart: ms("07:24"),
    arrive: ms("07:58"),
  });
  assert.equal(plain.departAt, new Date(ms("07:24")).toISOString());
  assert.equal(plain.routeDetail, null);
});

test("紐づいていない移動の記録は、出発が開始にいちばん近い電車の移動を選ぶ", () => {
  const later = { ...travel, id: "t2", departAt: at("08:30"), arriveAt: at("09:00") };
  const car = { ...travel, id: "t3", mode: "CAR", departAt: at("07:06") };
  assert.equal(pickDepartureTravel(running("07:06", null), [later, car, travel])?.id, "t1");
  assert.equal(pickDepartureTravel({ title: "仕事", startedAt: at("07:06"), travelId: null }, [travel]), null);
  assert.equal(pickDepartureTravel(running("07:06", "t3"), [car]), null);
});

test("発車前に出て遅れがわずかなら、予定の電車の発車時刻まで出す（issue #2010）", () => {
  // 6:27に出て徒歩20分、6:46発。6:52発の候補があっても、乗車後の6:56には出さない
  const boarded = { ...travel, departAt: at("06:46"), arriveAt: at("07:20") };
  const input = { travel: boarded, trains: [train("p", 406), train("n", 412)], fallbackWalk: 20 };
  const run = (now: string) => suggest("06:27", { ...input, now: ms(now) });
  assert.equal(run("06:45")?.expiresAt, ms("06:46"));
  assert.equal(run("06:45")?.candidate?.train.id, "n");
  assert.equal(run("06:46"), null);
  assert.equal(run("06:56"), null);
});

test("遅れ5分までは発車時刻まで、6分からは候補の発車時刻まで出す", () => {
  assert.equal(suggest("07:07")?.expiresAt, ms("07:12"));
  assert.equal(suggest("07:08")?.expiresAt, ms("07:24"));
  assert.notEqual(suggest("07:08", { now: ms("07:23") }), null);
  assert.equal(suggest("07:08", { now: ms("07:24") }), null);
});

test("発車後に家を出たときは、遅れがわずかでも候補の発車時刻まで出す", () => {
  const result = suggest("07:15", { fallbackWalk: 0 });
  assert.equal(result?.status, "late");
  assert.equal(result?.candidate?.train.id, "c");
  assert.equal(result?.expiresAt, ms("07:24"));
  assert.equal(suggest("07:12", { fallbackWalk: 3 })?.expiresAt, ms("07:24"));
});

test("候補の無い提案は、駅に着く見込みの15分後まで出す", () => {
  const input = { trains: [trains[1]] };
  assert.equal(suggest("07:20", input)?.expiresAt, ms("07:45"));
  assert.notEqual(suggest("07:20", { ...input, now: ms("07:44") }), null);
  assert.equal(suggest("07:20", { ...input, now: ms("07:45") }), null);
});

test("前の電車の提案は、その電車の発車時刻まで出す", () => {
  assert.equal(suggest("06:46")?.expiresAt, ms("07:00"));
  assert.equal(suggest("06:46", { now: ms("07:00") }), null);
});
