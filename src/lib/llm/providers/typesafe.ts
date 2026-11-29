// TypeSafeのSystem Oneモデル（Jev）を呼ぶアダプタ（issue #725）。入口は `llm/client.ts`。
//
// Jevは文章を書かず、渡した選択肢から1つと確率だけを返す（POST /v1/systemone）。候補に無い答えが
// 構造上返らないため、分類に向く。issue-deckの `src/lib/typesafe/system-one.ts` と同じ呼び方で、
// 公式SDKは依存を増やすだけなので使わず、生のfetchで呼ぶ。
// 失敗しても投げず null を返す（呼び出し元が手動選択のまま続けられるように）。

import { extractUsageTokens, type AnthropicUsage } from "@/lib/ai-usage";
import type { ChoiceAdapter } from "@/lib/llm/types";
import { getSharedToken } from "@/lib/shared-token";

const DEFAULT_BASE_URL = "https://api.typesafe.ai";

type SystemOneResponse = {
  model?: unknown;
  answers?: Record<string, { type?: string; choice?: unknown } | undefined>;
  usage?: AnthropicUsage;
};

function systemOneUrl(): string {
  // キーを持たない環境から経路だけを確かめるための差し替え口（公式SDKと同じ環境変数）。
  const base = process.env.TYPESAFE_BASE_URL?.trim().replace(/\/+$/, "") || DEFAULT_BASE_URL;
  return `${base}/v1/systemone`;
}

export const typeSafeAdapter: ChoiceAdapter = {
  /** 共有トークン（issue-deck）→ 環境変数の順で引く（issue #860）。 */
  readCredential: () => getSharedToken("TYPESAFE_API_KEY", "TYPESAFE_API_KEY"),

  async askChoice(request) {
    let response: Response;
    try {
      response = await fetch(systemOneUrl(), {
        method: "POST",
        headers: { Authorization: `Bearer ${request.credential}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: request.model,
          state: request.state,
          questions: { choice: request.question },
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(request.timeoutMs),
      });
    } catch (error) {
      console.error("[dayspan] typesafe request failed:", error instanceof Error ? error.message : error);
      return null;
    }

    if (!response.ok) {
      console.error(`[dayspan] typesafe request failed (${response.status})`);
      return null;
    }

    let json: SystemOneResponse;
    try {
      json = (await response.json()) as SystemOneResponse;
    } catch {
      return null;
    }
    if (!json || typeof json !== "object" || !json.answers) return null;

    const answer = json.answers.choice;
    const choice = answer?.type === "choice" && typeof answer.choice === "string" && answer.choice ? answer.choice : null;
    return {
      choice,
      model: typeof json.model === "string" && json.model.trim() ? json.model.trim() : undefined,
      usage: extractUsageTokens(json.usage),
    };
  },
};
