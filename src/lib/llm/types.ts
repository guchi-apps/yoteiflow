// 提供元に依らない、呼び出しの入出力の形（issue #1796）。

import type { AiUsageTokens } from "@/lib/ai-usage";

export type TextRequest = {
  credential: string;
  model: string;
  maxTokens: number;
  prompt: string;
  /** HTTPエラーのときに投げるメッセージの頭。ステータスコードを `(status)` として後ろへ足す。 */
  failureMessage: string;
};

export type ChoiceQuestion = {
  type: "choice";
  instructions?: string;
  /** ラベル → 説明（説明が無ければ null） */
  criteria: Record<string, string | null>;
};

export type ChoiceRequest = {
  credential: string;
  model: string;
  state: string;
  question: ChoiceQuestion;
  timeoutMs: number;
};

/** 応答が返った（＝使用量を記録する）呼び出しの結果。`model` は応答が返したモデルID。 */
type Billed = { model: string | undefined; usage: AiUsageTokens };

export type TextAdapter = {
  readCredential: () => Promise<string | undefined>;
  /** 応答が返らなければ投げる。 */
  generateText: (request: TextRequest) => Promise<Billed & { text: string | undefined }>;
};

export type ChoiceAdapter = {
  readCredential: () => Promise<string | undefined>;
  /** 応答が返らなければ投げずに null。 */
  askChoice: (request: ChoiceRequest) => Promise<(Billed & { choice: string | null }) | null>;
};
