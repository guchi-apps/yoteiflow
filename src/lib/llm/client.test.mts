import assert from "node:assert/strict";
import test from "node:test";

import type { AiUsageRecord } from "@/lib/ai-usage";
import { generateText, isLlmConfigured } from "@/lib/llm/client";
import { setAiUsageRecorder } from "@/lib/llm/usage";

const REQUEST = {
  feature: "place-suggest",
  maxTokens: 1024,
  prompt: "秘密のプロンプト本文",
  failureMessage: "失敗しました",
} as const;

let sent: { url: string; init?: RequestInit } | null = null;

/** `fetch` と記録先を差し替えて `fn` を動かす。差し替え忘れると開発DBへ行を書くため、必ずここを通す。 */
async function withStubs(
  respond: () => Response | Promise<Response>,
  fn: (records: AiUsageRecord[]) => Promise<void>,
  recorder?: (record: AiUsageRecord) => Promise<void>,
) {
  const records: AiUsageRecord[] = [];
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const previous = setAiUsageRecorder(
    recorder ??
      (async (record) => {
        records.push(record);
      }),
  );
  const originalToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "token";
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent = { url: String(url), init };
    return respond();
  }) as typeof fetch;
  console.error = () => {};
  try {
    await fn(records);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    setAiUsageRecorder(previous);
    if (originalToken === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = originalToken;
  }
}

const okBody = (extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      content: [{ type: "text", text: " {\"places\": []} " }],
      usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 10, cache_creation_input_tokens: 4 },
      ...extra,
    }),
    { status: 200 },
  );

test("generateText: 成功した応答を機能・モデル・トークン数で1行記録し、テキストを返す", async () => {
  await withStubs(okBody, async (records) => {
    const { text } = await generateText(REQUEST);
    assert.equal(text, '{"places": []}');
    assert.deepEqual(records, [
      {
        feature: "place-suggest",
        // 応答が返した日付付きのIDを記録する
        model: "claude-haiku-4-5-20251001",
        inputTokens: 120,
        outputTokens: 30,
        cacheReadTokens: 10,
        cacheWriteTokens: 4,
      },
    ]);
  });
});

test("generateText: 応答にモデルIDが無ければ要求したIDを記録する", async () => {
  await withStubs(
    () => okBody({ model: undefined }),
    async (records) => {
      await generateText(REQUEST);
      assert.equal(records[0].model, "claude-haiku-4-5");
    },
  );
});

test("generateText: 記録するのはトークン数だけで、プロンプトも応答本文も持たない", async () => {
  await withStubs(okBody, async (records) => {
    await generateText(REQUEST);
    assert.deepEqual(Object.keys(records[0]).sort(), [
      "cacheReadTokens",
      "cacheWriteTokens",
      "feature",
      "inputTokens",
      "model",
      "outputTokens",
    ]);
    assert.ok(!JSON.stringify(records[0]).includes("秘密のプロンプト本文"));
  });
});

test("generateText: HTTPエラーは数えずに投げる（usageが無く課金もされない）", async () => {
  await withStubs(
    () => new Response("overloaded", { status: 529 }),
    async (records) => {
      await assert.rejects(generateText(REQUEST), /失敗しました \(529\)/);
      assert.deepEqual(records, []);
    },
  );
});

test("generateText: 通信が届かなかった呼び出しも数えない", async () => {
  await withStubs(
    () => Promise.reject(new TypeError("fetch failed")),
    async (records) => {
      await assert.rejects(generateText(REQUEST), /fetch failed/);
      assert.deepEqual(records, []);
    },
  );
});

test("generateText: 記録に失敗してもAIの結果は返す", async () => {
  await withStubs(
    okBody,
    async () => {
      const { text } = await generateText(REQUEST);
      assert.equal(text, '{"places": []}');
    },
    async () => {
      throw new Error("db down");
    },
  );
});

test("generateText: テキストの無い応答もトークンは使っているので数える", async () => {
  await withStubs(
    () => okBody({ content: [] }),
    async (records) => {
      const { text } = await generateText(REQUEST);
      assert.equal(text, undefined);
      assert.equal(records.length, 1);
    },
  );
});

test("generateText: 機能の既定モデルと認証値で呼ぶ", async () => {
  await withStubs(okBody, async () => {
    await generateText(REQUEST);
    assert.equal(sent?.url, "https://api.anthropic.com/v1/messages");
    assert.equal(new Headers(sent?.init?.headers).get("authorization"), "Bearer token");
    assert.equal(JSON.parse(String(sent?.init?.body)).model, "claude-haiku-4-5");
  });
});

test("generateText: 認証値が無ければ呼ばずに投げる", async () => {
  await withStubs(okBody, async (records) => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    sent = null;
    assert.equal(await isLlmConfigured("place-suggest"), false);
    await assert.rejects(generateText(REQUEST), /CLAUDE_CODE_OAUTH_TOKEN が未設定です/);
    assert.equal(sent, null);
    assert.deepEqual(records, []);
  });
});
