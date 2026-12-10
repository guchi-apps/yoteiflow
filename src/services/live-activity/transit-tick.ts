import { isApnsConfigured } from "@/lib/apns/config";
import { db } from "@/lib/db";
import { refreshLiveActivityTransit } from "@/services/live-activity/notify";

/**
 * 記録中の移動の発車・到着の時刻に、ライブアクティビティの乗換案内を切り替えるタイマー（issue #1964）。
 *
 * 前回見た時刻から今回までに発車・到着があった記録へ `update` を送る。見た時刻はメモリに持つため、
 * 再起動をまたいだ回は送らない（端末側は `stale-date` とアプリを開いたときの突き合わせで揃う）。
 * PM2はDaySpanを1プロセスで動かすので、二重には送られない。
 */
const TICK_MS = 15_000;

let lastCheckedSeconds: number | null = null;

export function startLiveActivityTransitScheduler(): void {
  if (lastCheckedSeconds !== null || !isApnsConfigured()) return;
  lastCheckedSeconds = Math.floor(Date.now() / 1000);
  setInterval(() => void runLiveActivityTransitTick(), TICK_MS).unref();
}

async function runLiveActivityTransitTick(): Promise<void> {
  const since = lastCheckedSeconds;
  const until = Math.floor(Date.now() / 1000);
  if (since === null || until <= since) return;
  // 処理の前に進める。次の回が重なっても、同じ時間帯を2回見ない
  lastCheckedSeconds = until;
  try {
    const rows = await db.runningActivity.findMany({
      where: { travelId: { not: null } },
      select: { userId: true },
    });
    await Promise.all(rows.map((row) => refreshLiveActivityTransit(row.userId, since, until)));
  } catch (error) {
    console.error("[dayspan] live activity transit tick failed:", error);
  }
}
