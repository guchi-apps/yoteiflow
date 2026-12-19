import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CalendarFetchTimeoutError,
  RETRY_BASE_MS,
  fetchJsonWithTimeout,
  retryDelayMs,
} from "@/components/calendar/calendar-fetch";

describe("retryDelayMs", () => {
  it("15秒から倍に広げ、自動更新の間隔で頭打ちにする", () => {
    const cap = 300_000;
    assert.equal(retryDelayMs(0, cap), 15_000);
    assert.equal(retryDelayMs(1, cap), 30_000);
    assert.equal(retryDelayMs(2, cap), 60_000);
    assert.equal(retryDelayMs(3, cap), 120_000);
    assert.equal(retryDelayMs(4, cap), 240_000);
    assert.equal(retryDelayMs(5, cap), 300_000);
    assert.equal(retryDelayMs(100, cap), 300_000);
  });

  it("上限が最初の待ちより短くても最初の待ちは守る", () => {
    assert.equal(retryDelayMs(0, 1_000), RETRY_BASE_MS);
    assert.equal(retryDelayMs(3, 1_000), RETRY_BASE_MS);
  });

  it("不正な回数は0回目として扱う", () => {
    assert.equal(retryDelayMs(-1, 300_000), RETRY_BASE_MS);
    assert.equal(retryDelayMs(Number.NaN, 300_000), RETRY_BASE_MS);
  });
});

describe("fetchJsonWithTimeout", () => {
  it("応答を読み、保存済みの印を返す", async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ ok: 1 }), {
        headers: { "X-Dayspan-Stale": "1" },
      })) as typeof fetch;
    const result = await fetchJsonWithTimeout<{ ok: number }>("/x", undefined, 1_000, fetcher);
    assert.deepEqual(result, { data: { ok: 1 }, stale: true });
  });

  it("200番台以外は投げる", async () => {
    const fetcher = (async () => new Response("", { status: 502 })) as typeof fetch;
    await assert.rejects(fetchJsonWithTimeout("/x", undefined, 1_000, fetcher), /status 502/);
  });

  it("時間内に返らなければ打ち切って専用のエラーを投げる", async () => {
    const fetcher = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    await assert.rejects(
      fetchJsonWithTimeout("/x", undefined, 10, fetcher),
      (error: unknown) => error instanceof CalendarFetchTimeoutError,
    );
  });
});
