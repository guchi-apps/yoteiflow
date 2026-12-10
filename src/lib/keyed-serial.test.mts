import assert from "node:assert/strict";
import { test } from "node:test";

import { createKeyedSerial } from "@/lib/keyed-serial";

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("同じキーの「確かめてから作る」は並行して呼んでも1件しか作らない", async () => {
  const run = createKeyedSerial();
  const events: string[] = [];
  const record = () =>
    run("user", async () => {
      const exists = events.length > 0;
      await tick();
      if (exists) return "overlapping";
      events.push("sleep");
      return "saved";
    });

  assert.deepEqual(await Promise.all([record(), record()]), ["saved", "overlapping"]);
  assert.equal(events.length, 1);
});

test("キーが違えば待たない", async () => {
  const run = createKeyedSerial();
  let release!: () => void;
  const blocked = run("a", () => new Promise<void>((resolve) => (release = resolve)));

  assert.equal(await run("b", async () => "done"), "done");
  release();
  await blocked;
});

test("前の処理が失敗しても次は走り、失敗は呼び出し元へ返る", async () => {
  const run = createKeyedSerial();
  const failed = run("user", async () => {
    throw new Error("boom");
  });
  const next = run("user", async () => "done");

  await assert.rejects(failed, /boom/);
  assert.equal(await next, "done");
});
