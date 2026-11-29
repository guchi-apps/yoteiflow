# LLMの呼び出し（提供元・モデルの足し方）

LLMの呼び出しは、提供元に依らない入口の裏にまとめている（issue #1796）。

| ファイル | 役割 |
| --- | --- |
| `src/lib/llm/client.ts` | 呼び出し側が使う入口。`generateText`（文章の生成）・`askChoice`（選択肢から1つ）・`isLlmConfigured`。使用量の記録もここ |
| `src/lib/llm/catalog.ts` | 提供元・モデル・機能ごとの既定モデルの一覧。モデルIDの型はここから導く |
| `src/lib/llm/providers/` | 提供元ごとの通信（アダプタ）。形は `llm/types.ts` の `TextAdapter` / `ChoiceAdapter` |

呼び出し側（`ai-*.ts`・APIルート）は機能名だけを渡し、提供元・モデルID・認証値の環境変数名を直接書かない。
画面やエラー文に出す呼び名・未設定の環境変数名は `llmFor(feature)` から引く。

## モデルを足す・差し替える

1. `catalog.ts` の `LLM_MODELS` に1件足す（キーは提供元へ送るモデルID。`provider`・`kind`・`label`・`family`）
2. 使わせたい機能の `TEXT_FEATURE_MODELS` / `CHOICE_FEATURE_MODELS` を書き換える
3. `catalog.test.mts` の「既定モデルは変えていない」の期待値を直す

呼び出し側は直さない。

## 提供元を足す

1. `catalog.ts` の `LLM_PROVIDERS` に足す（`label`・`credentialName`）
2. `providers/<名前>.ts` に、扱う `kind` のアダプタを書く
   - 使用量は `AiUsageTokens` へ直して返す（`inputTokens` は**キャッシュに載らなかった分**）。記録はアダプタではしない
   - `model` は応答が返したモデルID（無ければ `undefined`。要求したIDが記録される）
   - `generateText` は応答が返らなければ投げる。`askChoice` は投げずに `null`
3. 「モデルを足す」の手順でモデルを足す
4. `client.ts` の `TEXT_ADAPTERS` / `CHOICE_ADAPTERS` と `CREDENTIAL_READERS` に登録する。書き忘れは型エラーになる
5. 認証値を本番へ渡す（`.github/secrets-manifest.tsv`・`deploy.yml`・`docs/setup-checklist.md`）。
   入力内容を送る外部サービスが増えるので、`docs/spec.md` に何を送るかを書く

新しい `kind`（呼び方）が要るときは、`LlmModelKind`・アダプタの型・アダプタ表・`client.ts` の入口を足す。

提供元で分岐するコードは `Record<…ProviderId, …>`（または `switch` ＋ `never` の網羅検査）で書き、
「Xでなければ既定」の2択にしない。

## 機能（呼び出し箇所）を足す

1. `src/lib/ai-usage.ts` の `AI_FEATURES` と `AI_FEATURE_LABELS` に足す
2. `catalog.ts` の `TEXT_FEATURE_MODELS` / `CHOICE_FEATURE_MODELS` に既定モデルを足す
3. `client.ts` の `generateText` / `askChoice` を呼ぶ

## 費用

このアプリは費用を計算しない。トークン数を `GET /api/internal/ai-usage` で ops-dashboard へ渡すだけで
（`docs/internal-api.md`）、単価は一覧に持たない。アプリ内で費用を出すことになったら `LLM_MODELS` の項目に足し、
`satisfies` の型で必須にする。
