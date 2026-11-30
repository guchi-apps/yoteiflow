// 提供元・モデル・機能ごとの既定モデルの一覧（issue #1796）。足し方は docs/llm.md。
//
// 提供元・モデルの性質はここだけに書き、型（モデルID・必要なアダプタ）はこの一覧から導く。
// 費用はこのアプリでは計算しない（トークン数を ops-dashboard へ渡すだけ）ため、単価は持たない。

import type { AiFeature } from "@/lib/ai-usage";

export const LLM_PROVIDERS = {
  anthropic: { label: "Anthropic API", credentialName: "CLAUDE_CODE_OAUTH_TOKEN" },
  typesafe: { label: "TypeSafe", credentialName: "TYPESAFE_API_KEY" },
} as const satisfies Record<string, { label: string; credentialName: string }>;

export type LlmProviderId = keyof typeof LLM_PROVIDERS;

/** `text` は文章を生成する。`choice` は渡した選択肢から1つを選ぶだけ。 */
export type LlmModelKind = "text" | "choice";

type LlmModel = {
  provider: LlmProviderId;
  kind: LlmModelKind;
  label: string;
  /** 画面やエラー文に出す呼び名（版を含まない）。 */
  family: string;
};

/** キーは提供元へ送るモデルID。 */
export const LLM_MODELS = {
  // プラン枠の消費を抑えるため軽量なモデルを使う。
  "claude-haiku-4-5": { provider: "anthropic", kind: "text", label: "Claude Haiku 4.5", family: "Claude" },
  "jev-latest": { provider: "typesafe", kind: "choice", label: "Jev", family: "Jev" },
} as const satisfies Record<string, LlmModel>;

export type LlmModelId = keyof typeof LLM_MODELS;

type ModelIdOf<K extends LlmModelKind> = {
  [M in LlmModelId]: (typeof LLM_MODELS)[M]["kind"] extends K ? M : never;
}[LlmModelId];

export type TextModelId = ModelIdOf<"text">;
export type ChoiceModelId = ModelIdOf<"choice">;

/** その種類のモデルを持つ提供元。アダプタはこの全員ぶん必要になる。 */
export type TextProviderId = (typeof LLM_MODELS)[TextModelId]["provider"];
export type ChoiceProviderId = (typeof LLM_MODELS)[ChoiceModelId]["provider"];

/** 機能ごとの既定モデル。呼び出し側はモデルを指定せず、機能名だけを渡す。 */
export const TEXT_FEATURE_MODELS = {
  "place-suggest": "claude-haiku-4-5",
} as const satisfies Partial<Record<AiFeature, TextModelId>>;

export const CHOICE_FEATURE_MODELS = {
  "shopping-category-suggest": "jev-latest",
  "task-tag-suggest": "jev-latest",
} as const satisfies Partial<Record<AiFeature, ChoiceModelId>>;

export type TextFeature = keyof typeof TEXT_FEATURE_MODELS;
export type ChoiceFeature = keyof typeof CHOICE_FEATURE_MODELS;
export type LlmFeature = TextFeature | ChoiceFeature;

const FEATURE_MODELS: Record<LlmFeature, LlmModelId> = { ...TEXT_FEATURE_MODELS, ...CHOICE_FEATURE_MODELS };

/** 機能が使うモデルと提供元の性質。 */
export function llmFor(feature: LlmFeature) {
  const modelId = FEATURE_MODELS[feature];
  const model = LLM_MODELS[modelId];
  return { modelId, model, provider: LLM_PROVIDERS[model.provider] };
}
