// Anthropic の /v1/messages を呼ぶアダプタ（issue #680）。入口は `llm/client.ts`。
//
// `CLAUDE_CODE_OAUTH_TOKEN`（user:inferenceスコープ）で直接呼ぶ。新しい依存を増やさずSDKは使わない。

import { extractUsageTokens, type AnthropicUsage } from "@/lib/ai-usage";
import type { TextAdapter } from "@/lib/llm/types";

const ANTHROPIC_API = "https://api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";
const OAUTH_BETA = "oauth-2025-04-20";

type AnthropicMessageResponse = {
  content?: { type: string; text?: string }[];
  /** 応答が返したモデルID。日付付き（`claude-haiku-4-5-20251001`）のことがある。 */
  model?: unknown;
  usage?: AnthropicUsage;
};

export const anthropicAdapter: TextAdapter = {
  readCredential: async () => process.env.CLAUDE_CODE_OAUTH_TOKEN,

  async generateText(request) {
    const res = await fetch(`${ANTHROPIC_API}/v1/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${request.credential}`,
        "anthropic-beta": OAUTH_BETA,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: request.model,
        max_tokens: request.maxTokens,
        messages: [{ role: "user", content: request.prompt }],
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      throw new Error(`${request.failureMessage} (${res.status})`);
    }

    const json = (await res.json()) as AnthropicMessageResponse;
    return {
      text: json.content?.find((block) => block.type === "text")?.text?.trim(),
      model: typeof json.model === "string" && json.model.trim() ? json.model.trim() : undefined,
      usage: extractUsageTokens(json.usage),
    };
  },
};
