import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

import { resetSharedTokenCache } from "@/lib/shared-token";

/** 送信そのものは差し替え、どの鍵で `runTick` まで届くかだけを確かめる（issue #1953）。 */
const STUB = "export const runTick = async () => { globalThis.__ticks += 1; };";
register(
  `data:text/javascript,${encodeURIComponent(`
    export function resolve(specifier, context, nextResolve) {
      if (specifier === "@/services/notifications/scheduler") {
        return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(STUB)}), format: "module", shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }
  `)}`,
);

const counter = globalThis as unknown as { __ticks: number };
counter.__ticks = 0;

const { POST } = await import("@/app/api/internal/notifications/dispatch/route");

function post(key: string): Promise<Response> {
  return POST(
    new Request("https://example.test/api/internal/notifications/dispatch", {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
    }),
  );
}

test("通知の送信は書き込み用の鍵だけで走り、読み取り用の鍵では走らない", async () => {
  // 共有トークンAPIへ行かせず、環境変数のフォールバックで判定させる。
  delete process.env.SHARED_TOKEN_API_SECRET;
  process.env.INTERNAL_API_KEY = "read-key";
  process.env.INTERNAL_EVENTS_API_KEY = "events-key";
  resetSharedTokenCache();

  assert.equal((await post("read-key")).status, 401);
  assert.equal(counter.__ticks, 0);

  assert.equal((await post("events-key")).status, 200);
  assert.equal(counter.__ticks, 1);
});
