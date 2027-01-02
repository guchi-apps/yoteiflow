// AIの使用量の保存と集計（issue #680）。DBに触れる部分だけをここに置く。
// 集計結果を返す形は `ai-usage.ts`。

import {
  LAST_24H_MS,
  LAST_7D_MS,
  buildAiUsageDaily,
  buildAiUsageResponse,
  dailyRangeStart,
  type AiUsageDailyResponse,
  type AiUsageGroup,
  type AiUsageRecord,
  type AiUsageResponse,
} from "@/lib/ai-usage";
import { db } from "@/lib/db";

/** LLMの1回の呼び出しぶんを記録する。 */
export async function saveAiUsage(record: AiUsageRecord): Promise<void> {
  await db.aiUsageLog.create({
    data: {
      feature: record.feature,
      model: record.model,
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      cacheReadTokens: record.cacheReadTokens,
      cacheWriteTokens: record.cacheWriteTokens,
    },
  });
}

async function sumBetween(since: Date, until: Date): Promise<AiUsageGroup[]> {
  const rows = await db.aiUsageLog.groupBy({
    by: ["feature", "model"],
    // 24時間側も7日間側も同じ `until` で切る。別々に現在時刻を取ると、
    // 2つのクエリの合間に入った呼び出しが24時間側にだけ数えられうる。
    where: { createdAt: { gte: since, lte: until } },
    _count: { _all: true },
    _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true },
  });

  return rows.map((row) => ({
    feature: row.feature,
    model: row.model,
    calls: row._count._all,
    inputTokens: row._sum.inputTokens ?? 0,
    outputTokens: row._sum.outputTokens ?? 0,
    cacheReadTokens: row._sum.cacheReadTokens ?? 0,
    cacheWriteTokens: row._sum.cacheWriteTokens ?? 0,
  }));
}

/** Jevの行だけに絞る条件。`ai-usage.ts` の `JEV_MODEL` と同じ範囲。 */
const JEV_WHERE = { OR: [{ model: "jev" }, { model: { startsWith: "jev-" } }] };

/** Jevの日ごとの内訳と、記録がそろっている最も古い時刻。 */
async function getJevDaily(now: Date): Promise<AiUsageDailyResponse> {
  const [rows, oldest] = await Promise.all([
    db.aiUsageLog.findMany({
      where: { ...JEV_WHERE, createdAt: { gte: dailyRangeStart(now), lte: now } },
      select: { feature: true, model: true, inputTokens: true, createdAt: true },
    }),
    // 行は消していないので、最も古いJevの行がそのまま「記録がそろっている」始まりになる
    db.aiUsageLog.findFirst({ where: JEV_WHERE, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
  ]);
  return buildAiUsageDaily(rows, oldest?.createdAt ?? null, now);
}

/** 機能×モデルごとの直近24時間・7日間の使用量と、Jevの日ごとの内訳。 */
export async function getAiUsageResponse(now = new Date()): Promise<AiUsageResponse & AiUsageDailyResponse> {
  const [last24h, last7d, daily] = await Promise.all([
    sumBetween(new Date(now.getTime() - LAST_24H_MS), now),
    sumBetween(new Date(now.getTime() - LAST_7D_MS), now),
    getJevDaily(now),
  ]);
  return { ...buildAiUsageResponse(last24h, last7d), ...daily };
}
