import assert from "node:assert/strict";
import test from "node:test";

import { AI_FEATURES } from "@/lib/ai-usage";
import { CHOICE_FEATURE_MODELS, LLM_MODELS, TEXT_FEATURE_MODELS } from "@/lib/llm/catalog";

/** 呼び出し元が無くなり、過去の行の表示名だけ残している機能。 */
const RETIRED = ["travel-estimate"];

test("使っている機能はどれも、既定モデルを1つだけ持つ", () => {
  const assigned = [...Object.keys(TEXT_FEATURE_MODELS), ...Object.keys(CHOICE_FEATURE_MODELS)];
  assert.deepEqual(assigned.sort(), AI_FEATURES.filter((feature) => !RETIRED.includes(feature)).sort());
});

test("機能の既定モデルは、呼び方（text / choice）に合う", () => {
  for (const id of Object.values(TEXT_FEATURE_MODELS)) assert.equal(LLM_MODELS[id].kind, "text");
  for (const id of Object.values(CHOICE_FEATURE_MODELS)) assert.equal(LLM_MODELS[id].kind, "choice");
});

test("既定モデルは変えていない", () => {
  assert.deepEqual(
    { ...TEXT_FEATURE_MODELS, ...CHOICE_FEATURE_MODELS },
    {
      "place-suggest": "claude-haiku-4-5",
      "shopping-category-suggest": "jev-latest",
      "task-tag-suggest": "jev-latest",
    },
  );
});
