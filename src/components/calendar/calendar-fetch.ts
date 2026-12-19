/**
 * カレンダーのデータ取得（`/api/calendar`）を、遅い・不安定な回線でも止めないための部品（issue #2014）。
 *
 * - 打ち切り: 返事の来ない要求を待ち続けると、月表示・日/3日/週表示とも「取得中」の印が
 *   残ったまま以後の取り直しをすべて飛ばしてしまう。一定時間で打ち切って失敗として扱う。
 * - 段階的な再試行: 失敗・保存済み（古い内容）・取得元の一部失敗のあとは、自動更新の間隔
 *   （既定5分）を待たずに、間隔を広げながら取り直す。上限は自動更新の間隔にし、失敗が続いても
 *   正常時より頻繁に問い合わせ続けることはない。
 *
 * このファイルは `node --test` で読めるよう、ReactにもNext.jsにも依存しない。
 */

/** 1回の取得を打ち切るまでの時間。サーバーはGoogle・Notionをまとめて読むため短くしすぎない。 */
export const CALENDAR_FETCH_TIMEOUT_MS = 20_000;

/** 再試行の最初の待ち。以後は倍々に広げる。 */
export const RETRY_BASE_MS = 15_000;

/**
 * `attempt` 回目（0始まり）の再試行までの待ち。15秒→30秒→60秒…と倍に広げ、`capMs`
 * （自動更新の間隔）で頭打ちにする。`capMs` が最初の待ちより短くても最初の待ちは守る。
 */
export function retryDelayMs(attempt: number, capMs: number): number {
  const safeAttempt = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const cap = Math.max(capMs, RETRY_BASE_MS);
  // 2の累乗が大きくなりすぎないよう、上限を超えた時点で打ち切る。
  const exponent = Math.min(safeAttempt, 20);
  return Math.min(RETRY_BASE_MS * 2 ** exponent, cap);
}

/** 打ち切りで失敗したことを示す。呼び出し側は通常の通信失敗と同じに扱ってよい。 */
export class CalendarFetchTimeoutError extends Error {
  constructor() {
    super("calendar fetch timed out");
    this.name = "CalendarFetchTimeoutError";
  }
}

/**
 * `fetch` で取得してJSONまで読む。応答の頭だけでなく本文の読み終わりまでを打ち切りの
 * 対象にする（遅い回線では本文の途中で止まることもあるため）。200番台以外は投げる。
 * `stale` は Service Worker が保存済みを代わりに返したか（`X-Dayspan-Stale`・issue #718）。
 */
export async function fetchJsonWithTimeout<T>(
  input: string,
  init: RequestInit | undefined,
  timeoutMs: number = CALENDAR_FETCH_TIMEOUT_MS,
  fetcher: typeof fetch = fetch,
): Promise<{ data: T; stale: boolean }> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetcher(input, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const stale = response.headers.get("X-Dayspan-Stale") === "1";
    const data = (await response.json()) as T;
    return { data, stale };
  } catch (cause) {
    if (timedOut) throw new CalendarFetchTimeoutError();
    throw cause;
  } finally {
    clearTimeout(timer);
  }
}
