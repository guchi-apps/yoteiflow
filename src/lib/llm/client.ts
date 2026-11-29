// LLMを呼ぶ共通の入口（issue #1796）。呼び出し側は提供元もモデルも指定せず、機能名だけを渡す。
// どれを使うかは `catalog.ts`、提供元ごとの通信は `providers/`。足し方は docs/llm.md。

import {
  llmFor,
  type ChoiceFeature,
  type ChoiceProviderId,
  type LlmFeature,
  type LlmProviderId,
  type TextFeature,
  type TextProviderId,
} from "@/lib/llm/catalog";
import { anthropicAdapter } from "@/lib/llm/providers/anthropic";
import { typeSafeAdapter } from "@/lib/llm/providers/typesafe";
import type { ChoiceAdapter, ChoiceQuestion, TextAdapter } from "@/lib/llm/types";
import { recordAiCall } from "@/lib/llm/usage";

/** 判定は1秒未満で返るモデル。入力欄から離れた直後の自動呼び出しなので長くは待たない。 */
export const CHOICE_TIMEOUT_MS = 8_000;

// 一覧へ提供元を足してアダプタを書き忘れると、ここが型エラーになる。
const TEXT_ADAPTERS: Record<TextProviderId, TextAdapter> = { anthropic: anthropicAdapter };
const CHOICE_ADAPTERS: Record<ChoiceProviderId, ChoiceAdapter> = { typesafe: typeSafeAdapter };

const CREDENTIAL_READERS: Record<LlmProviderId, () => Promise<string | undefined>> = {
  anthropic: anthropicAdapter.readCredential,
  typesafe: typeSafeAdapter.readCredential,
};

/** その機能が使う提供元の認証値があるか。 */
export async function isLlmConfigured(feature: LlmFeature): Promise<boolean> {
  return Boolean(await CREDENTIAL_READERS[llmFor(feature).model.provider]());
}

/**
 * 文章を生成させ、応答の最初のテキストを返す（無ければ `text` は undefined）。
 *
 * - 認証値の未設定・HTTPエラー・通信不達は投げる。応答が無く課金もされない前提のため記録しない
 * - 応答が返った時点で記録する。中身が後で解析できなくても、トークンは使っているため数える
 */
export async function generateText(request: {
  feature: TextFeature;
  maxTokens: number;
  prompt: string;
  failureMessage: string;
}): Promise<{ text: string | undefined }> {
  const { modelId, model, provider } = llmFor(request.feature);
  // `TextFeature` の既定モデルは `text` なので、提供元は必ず `TextProviderId`。
  const adapter = TEXT_ADAPTERS[model.provider as TextProviderId];
  const credential = await adapter.readCredential();
  if (!credential) throw new Error(`${provider.credentialName} が未設定です`);

  const result = await adapter.generateText({
    credential,
    model: modelId,
    maxTokens: request.maxTokens,
    prompt: request.prompt,
    failureMessage: request.failureMessage,
  });
  await recordAiCall({ feature: request.feature, model: result.model ?? modelId, ...result.usage });
  return { text: result.text };
}

/** 選択肢を1つ選ばせる。認証値の未設定・通信失敗・応答不正は null（投げない）。 */
export async function askChoice(request: {
  feature: ChoiceFeature;
  state: string;
  question: ChoiceQuestion;
  timeoutMs?: number;
}): Promise<string | null> {
  const { modelId, model } = llmFor(request.feature);
  const adapter = CHOICE_ADAPTERS[model.provider as ChoiceProviderId];
  const credential = await adapter.readCredential();
  if (!credential) return null;

  const result = await adapter.askChoice({
    credential,
    model: modelId,
    state: request.state,
    question: request.question,
    timeoutMs: request.timeoutMs ?? CHOICE_TIMEOUT_MS,
  });
  if (!result) return null;

  // 応答が返った時点で数える。答えを読めなくても、呼び出しそのものは行われている。
  await recordAiCall({ feature: request.feature, model: result.model ?? modelId, ...result.usage });
  return result.choice;
}
