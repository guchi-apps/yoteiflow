import assert from "node:assert/strict";
import test from "node:test";

import { buildApnsHeaders } from "@/lib/apns/send";
import {
  buildLiveActivityPayload,
  liveActivityResyncChange,
  planLiveActivity,
  planTokenRegistration,
  shouldHoldLiveActivityUpdate,
  toContentState,
  transitBoundaryPriority,
} from "@/lib/live-activity/payload";

const running = { title: "仕事", startedAt: "2026-10-02T01:00:00.000Z" };

test("ContentStateの時刻はUnix秒の数値", () => {
  const state = toContentState(running);
  assert.equal(typeof state.startedAtEpoch, "number");
  assert.equal(state.startedAtEpoch, Date.parse(running.startedAt) / 1000);
});

test("新規開始はstart、切り替えは更新先があればupdate1通、無ければstart", () => {
  assert.equal(planLiveActivity({ type: "started", running, switched: false }, true), "start");
  assert.equal(planLiveActivity({ type: "started", running, switched: true }, true), "update");
  assert.equal(planLiveActivity({ type: "started", running, switched: true }, false), "start");
});

test("停止はend、開始時刻の修正は更新先があればupdate", () => {
  assert.equal(planLiveActivity({ type: "stopped" }, true), "end");
  assert.equal(planLiveActivity({ type: "updated", running }, true), "update");
  assert.equal(planLiveActivity({ type: "updated", running }, false), "start");
});

test("startの本文は属性の型名・content-state・alertを持つ", () => {
  const payload = buildLiveActivityPayload("start", running, 1000) as { aps: Record<string, unknown> };
  assert.equal(payload.aps.event, "start");
  assert.equal(payload.aps["attributes-type"], "RecordingActivityAttributes");
  assert.deepEqual(payload.aps["content-state"], toContentState(running));
  assert.ok(payload.aps.alert);
  assert.equal(payload.aps.timestamp, 1000);
});

test("updateにもtimestampが入る（古い更新が表示に残らない）", () => {
  const payload = buildLiveActivityPayload("update", running, 2000) as { aps: Record<string, unknown> };
  assert.equal(payload.aps.timestamp, 2000);
});

test("endは即時に消す", () => {
  const payload = buildLiveActivityPayload("end", null, 1000) as { aps: Record<string, unknown> };
  assert.equal(payload.aps.event, "end");
  assert.equal(payload.aps["dismissal-date"], 1000);
});

test("liveactivityのヘッダーはtopicに.push-type.liveactivityを付け、alertは付けない", () => {
  const live = buildApnsHeaders({
    token: "ab", jwt: "j", bundleId: "com.example.app", pushType: "liveactivity", priority: 10, expiresAt: 1,
  });
  assert.equal(live["apns-topic"], "com.example.app.push-type.liveactivity");
  assert.equal(live["apns-push-type"], "liveactivity");

  const alert = buildApnsHeaders({
    token: "ab", jwt: "j", bundleId: "com.example.app", pushType: "alert", priority: 10, expiresAt: 1, collapseId: "x",
  });
  assert.equal(alert["apns-topic"], "com.example.app");
  assert.equal(alert["apns-push-type"], "alert");
  assert.equal(alert["apns-collapse-id"], "x");
});

test("トークン登録時、記録中でなければend・食い違えばupdate・一致か内容なしならkeep", () => {
  const shown = { ...toContentState(running), hasTransit: false };
  assert.equal(planTokenRegistration(null, shown, false), "end");
  assert.equal(planTokenRegistration(null, null, false), "end");
  assert.equal(planTokenRegistration(running, null, false), "keep");
  assert.equal(planTokenRegistration(running, shown, false), "keep");
  assert.equal(planTokenRegistration(running, { ...shown, startedAtEpoch: shown.startedAtEpoch + 0.0000001 }, false), "keep");
  assert.equal(planTokenRegistration(running, { ...shown, startedAtEpoch: shown.startedAtEpoch + 0.4 }, false), "update");
  assert.equal(planTokenRegistration(running, { ...shown, title: "睡眠" }, false), "update");
  assert.equal(planTokenRegistration(running, { ...shown, startedAtEpoch: shown.startedAtEpoch - 600 }, false), "update");
});

test("トークン登録時、経路があるのに表示が持たなければupdate", () => {
  const shown = { ...toContentState(running), hasTransit: false };
  assert.equal(planTokenRegistration(running, shown, true), "update");
  assert.equal(planTokenRegistration(running, { ...shown, hasTransit: true }, true), "keep");
  assert.equal(planTokenRegistration(running, null, true), "keep");
});

test("トークン登録時、経路なしが確定して表示に残っていればupdate・読めなければkeep", () => {
  const shown = { ...toContentState(running), hasTransit: true };
  assert.equal(planTokenRegistration(running, shown, false), "update");
  assert.equal(planTokenRegistration(running, shown, undefined), "keep");
  assert.equal(planTokenRegistration(running, { ...shown, hasTransit: false }, undefined), "keep");
});

test("経路を読めない回は、移動に紐づく記録の修正だけupdateを送らない", () => {
  const linked = { ...running, travelId: "t1" };
  const updated = { type: "updated", running: linked } as const;
  assert.equal(shouldHoldLiveActivityUpdate(updated, "update", undefined), true);
  assert.equal(shouldHoldLiveActivityUpdate(updated, "update", null), false);
  assert.equal(shouldHoldLiveActivityUpdate(updated, "start", undefined), false);
  assert.equal(
    shouldHoldLiveActivityUpdate({ type: "updated", running }, "update", undefined),
    false,
  );
  assert.equal(
    shouldHoldLiveActivityUpdate(
      { type: "started", running: linked, switched: true },
      "update",
      undefined,
    ),
    false,
  );
});

test("読み直しに失敗した回は何も送らず、記録なしはstopped・記録中は切り替え", () => {
  assert.equal(liveActivityResyncChange(undefined), null);
  assert.deepEqual(liveActivityResyncChange(null), { type: "stopped" });
  assert.deepEqual(liveActivityResyncChange(running), { type: "started", running, switched: true });
});

const transit = {
  rides: [
    { from: "高槻市", to: "南茨木", dep: 1000, arr: 1500 },
    { from: "南茨木", to: "大日", dep: 1700, arr: 2400 },
  ],
};

test("stale-dateは次の発車・到着。経路が無い・到着後は付けない", () => {
  const staleOf = (now: number, value?: typeof transit) =>
    (buildLiveActivityPayload("update", running, now, value) as { aps: Record<string, unknown> }).aps["stale-date"];
  assert.equal(staleOf(900, transit), 1000);
  assert.equal(staleOf(1000, transit), 1500);
  assert.equal(staleOf(2400, transit), undefined);
  assert.equal(staleOf(900), undefined);
});

test("発車をまたいだ回は優先度10、到着だけなら5、どちらも無ければ送らない", () => {
  assert.equal(transitBoundaryPriority(transit, 990, 1005), 10);
  assert.equal(transitBoundaryPriority(transit, 1495, 1510), 5);
  assert.equal(transitBoundaryPriority(transit, 1495, 1700), 10);
  assert.equal(transitBoundaryPriority(transit, 1000, 1015), null);
});
