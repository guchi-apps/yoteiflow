// AIの使用量の記録先（issue #680）。提供元によらず `client.ts` がここへ記録する。
//
// 記録するのは回数とトークン数だけで、プロンプト本文・応答・入力した文字列は持たない。

import type { AiUsageRecord } from "@/lib/ai-usage";

export type AiUsageRecorder = (record: AiUsageRecord) => Promise<void>;

// 既定の記録先はDB。`@/lib/db` はここで読み込まず呼ばれた時に読む（テストでPrismaを持ち込まないため）。
// テストは `setAiUsageRecorder` で差し替える。差し替え忘れると、`fetch` をスタブしたテストが開発DBへ行を書く。
let recorder: AiUsageRecorder = async (record) => {
  const { saveAiUsage } = await import("@/lib/ai-usage-log");
  await saveAiUsage(record);
};

/** テスト用。記録先を差し替え、元の記録先を返す。 */
export function setAiUsageRecorder(next: AiUsageRecorder): AiUsageRecorder {
  const previous = recorder;
  recorder = next;
  return previous;
}

/**
 * 記録に失敗しても投げない。すでに課金された結果を、記録できなかっただけで捨てないため。
 * 失敗はサーバーログに残る（このとき使用量が実際より少なく出る）。
 */
export async function recordAiCall(record: AiUsageRecord): Promise<void> {
  try {
    await recorder(record);
  } catch (error) {
    console.error("[dayspan] AI usage log failed:", error instanceof Error ? error.message : error);
  }
}
