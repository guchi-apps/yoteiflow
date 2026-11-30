import {
  claimOperation,
  IN_PROGRESS_RETRY_SECONDS,
  OPERATION_STATES,
  readProgress,
  type OperationIdentity,
  type OperationStore,
} from "@/services/internal/task-operations";
import type { ActivitySavedRange, RunningActivityItem } from "@/types/activity";

/**
 * 内部APIの記録の開始（`POST /api/internal/activities/start`・issue #1799）。
 *
 * 開始は「別の項目を記録中なら締めて切り替える」ため、再送がそのまま実行されると利用者が
 * 続けている記録を終わらせる。2つの条件で防ぐ。
 *
 * - 冪等キー: 同じ要求の再送・同時到着は1回しか実行せず、2回目以降は最初の結果を返す
 *   （記録は `InternalTaskOperation` を流用する。マイグレーション無し）
 * - 前提の状態（`expected`）: 呼び出し元が確かめた「いまの記録」と違えば何もしない。締めるのは
 *   その行だけで、置くのは行が無いときだけにするため、判定と更新の間に割り込まれても
 *   別の記録を上書きしない
 *
 * 途中で止まった要求は実行し直さない。記録中の行を置いたあと成功を記録する前に止まると、
 * 利用者が止めた記録を再送がもう一度始めてしまうため、引き取りと「行を置く途中の失敗」は
 * `reconciliation_required`（結果未確定。呼び出し元が現在の状態を確かめる）にする。
 *
 * DBとGoogleは差し込む。`node --test` で同時実行と再送をメモリ上で再現して確かめるため。
 */

export const ACTIVITY_START_OPERATION = "activity-start";

/** 呼び出し元が確かめた記録中の状態。`null` は「何も記録していない」。 */
export type ExpectedState = { title: string; startedAt: Date } | null;

export type InternalStartResult =
  | { status: "started" | "already_running"; running: RunningActivityItem; saved: ActivitySavedRange | null }
  /** 前提と違う。`saved` が非nullなのは、前の記録を締めた直後に他の操作が割り込んだときだけ */
  | { status: "record_changed"; running: RunningActivityItem | null; saved: ActivitySavedRange | null };

export type ActivityStartDeps = {
  store: OperationStore;
  now: () => Date;
  getRunning: (userId: string) => Promise<RunningActivityItem | null>;
  /** 指定が無ければ現在時刻。未来は例外 */
  resolveStartedAt: (at: Date | undefined, now: Date) => Date;
  /** 保存先が決まらなければ例外 */
  resolveCalendarId: (userId: string) => Promise<string>;
  /** `expected` の記録だけを締める。もう無い・置き換わっていれば null */
  stopExpected: (
    userId: string,
    endedAt: Date,
    expected: NonNullable<ExpectedState>,
  ) => Promise<ActivitySavedRange | null>;
  /** 記録中の行が無いときだけ置く。すでにあれば false */
  insertRunning: (
    userId: string,
    row: { title: string; calendarId: string; startedAt: Date },
  ) => Promise<boolean>;
};

function matches(running: RunningActivityItem | null, expected: ExpectedState): boolean {
  if (!running || !expected) return !running && !expected;
  return (
    running.title === expected.title &&
    new Date(running.startedAt).getTime() === expected.startedAt.getTime()
  );
}

async function transition(
  deps: ActivityStartDeps,
  userId: string,
  input: { title: string; startedAt?: Date },
  expected: ExpectedState,
  /** 行を置き始めたら立てる。ここから後の失敗は、置けたかどうか分からない */
  progress: Progress,
): Promise<InternalStartResult> {
  const current = await deps.getRunning(userId);
  // 同じ項目を記録中なら、締めて始め直さない（記録が細切れになる）。
  if (current?.title === input.title) return { status: "already_running", running: current, saved: null };
  if (!matches(current, expected)) return { status: "record_changed", running: current, saved: null };

  const startedAt = deps.resolveStartedAt(input.startedAt, deps.now());
  // 締める前に決める。締めた後で決まらないと分かると、止まっただけになる。
  const calendarId = await deps.resolveCalendarId(userId);

  let saved: ActivitySavedRange | null = null;
  if (expected) {
    saved = await deps.stopExpected(userId, startedAt, expected);
    if (!saved) return { status: "record_changed", running: await deps.getRunning(userId), saved: null };
    // 締めた時間帯は、この後の失敗で応答が失われても同じキーの再送で返せるよう先に残す。
    // 残さないと、再送は「何も記録していない」を見て record_changed・saved: null を返す。
    progress.saved = saved;
    await deps.store.update(progress.recordId, { result: { progress: { saved } } });
  }

  progress.inserting = true;
  const inserted = await deps.insertRunning(userId, { title: input.title, calendarId, startedAt });
  if (inserted) {
    return {
      status: "started",
      running: { title: input.title, calendarId, startedAt: startedAt.toISOString() },
      saved,
    };
  }

  progress.inserting = false;
  const latest = await deps.getRunning(userId);
  return latest?.title === input.title
    ? { status: "already_running", running: latest, saved }
    : { status: "record_changed", running: latest, saved };
}

type Progress = { recordId: string; inserting: boolean; saved: ActivitySavedRange | null };

export type InternalStartOutcome =
  | { kind: "done"; result: InternalStartResult; replayed: boolean }
  | { kind: "in_progress"; retryAfterSeconds: number }
  /**
   * 結果未確定。`saved` は前の記録を締めて予定にできていた時間帯（分かっていれば）。
   * `cause` はこの要求の中で起きた失敗（引き取っただけのときは無い）。
   */
  | { kind: "reconciliation_required"; saved: ActivitySavedRange | null; cause?: unknown };

/** 記録に残した途中経過から、締めた時間帯を読む。 */
function savedFromRecord(result: unknown): ActivitySavedRange | null {
  const saved = (readProgress(result) as { saved?: unknown }).saved;
  if (!saved || typeof saved !== "object") return null;
  const { start, end } = saved as { start?: unknown; end?: unknown };
  return typeof start === "string" && typeof end === "string" ? { start, end } : null;
}

/**
 * 冪等キーを確保してから開始する。判定まで進んだ結果（`record_changed` を含む）は保存し、
 * 同じキーでは二度と実行しない。前の記録を締める前・記録中の行を置く前の例外で抜けた場合だけ、
 * 同じキーで再試行できる（例外をそのまま投げる）。前の記録を締めた後の失敗は投げず、締めた時間帯を
 * 添えた `reconciliation_required` を返す（同じキーの再送でも同じ時間帯を返す）。
 */
export async function runInternalStart(
  deps: ActivityStartDeps,
  identity: Pick<OperationIdentity, "userId" | "idempotencyKey" | "requestHash">,
  input: { title: string; startedAt?: Date },
  expected: ExpectedState,
): Promise<InternalStartOutcome> {
  const claim = await claimOperation(
    deps.store,
    { ...identity, operation: ACTIVITY_START_OPERATION, taskId: null },
    deps.now(),
  );
  if (claim.kind === "in_progress") return { kind: "in_progress", retryAfterSeconds: IN_PROGRESS_RETRY_SECONDS };
  if (claim.kind === "succeeded") {
    return { kind: "done", result: claim.result as InternalStartResult, replayed: true };
  }

  if (claim.recovering) {
    await deps.store.update(claim.record.id, { state: OPERATION_STATES.unknown });
    return { kind: "reconciliation_required", saved: savedFromRecord(claim.record.result) };
  }

  const progress: Progress = { recordId: claim.record.id, inserting: false, saved: null };
  let result: InternalStartResult;
  try {
    result = await transition(deps, identity.userId, input, expected, progress);
  } catch (error) {
    if (progress.saved) {
      // 前の記録はもう予定になっている。同じキーで実行し直すと前提の記録が無いため
      // record_changed になるだけなので、結果未確定として締めた時間帯を残す。
      await deps.store
        .update(claim.record.id, { state: OPERATION_STATES.unknown, result: { progress: { saved: progress.saved } } })
        .catch(() => null);
      return { kind: "reconciliation_required", saved: progress.saved, cause: error };
    }
    // 行を置く前の失敗は、再試行しても前提の状態の照合があるため別の記録は終わらせない。
    await deps.store.update(claim.record.id, {
      state: progress.inserting ? OPERATION_STATES.unknown : OPERATION_STATES.notExecuted,
      result: null,
    });
    throw error;
  }

  await deps.store.update(claim.record.id, { state: OPERATION_STATES.succeeded, result });
  return { kind: "done", result, replayed: false };
}

/**
 * 本文の前提の状態を読む。両方 null なら「何も記録していない」。どちらかだけ null・欠け・
 * 読めない時刻・項目名が文字列でないものは `"invalid"`（推測で「何も無い」とみなさない）。
 */
export function parseStartExpected(body: {
  expectedTitle?: unknown;
  expectedStartedAt?: unknown;
}): ExpectedState | "invalid" {
  if (body.expectedTitle === null && body.expectedStartedAt === null) return null;
  if (typeof body.expectedTitle !== "string" || typeof body.expectedStartedAt !== "string") return "invalid";
  if (!body.expectedStartedAt) return "invalid";
  const startedAt = new Date(body.expectedStartedAt);
  if (Number.isNaN(startedAt.getTime())) return "invalid";
  return { title: body.expectedTitle, startedAt };
}

/** 停止のサービスを `stopExpected` の形にする。前提と違う（置き換わった）停止は null にする。 */
export function stopExpectedWith(
  stop: (
    userId: string,
    endedAt: Date,
    expected: NonNullable<ExpectedState>,
  ) => Promise<{ status: "saved"; range: ActivitySavedRange } | { status: "not_running" }>,
  isRecordChanged: (error: unknown) => boolean,
): ActivityStartDeps["stopExpected"] {
  return async (userId, endedAt, expected) => {
    try {
      const result = await stop(userId, endedAt, expected);
      return result.status === "saved" ? result.range : null;
    } catch (error) {
      if (isRecordChanged(error)) return null;
      throw error;
    }
  };
}

/** Prismaの一意制約違反（P2002）か。 */
export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

/** 行の作成を `insertRunning` の形にする。ユーザーの行がすでにある（一意制約）なら false。 */
export function insertRunningWith(
  create: (data: { userId: string; title: string; calendarId: string; startedAt: Date }) => Promise<unknown>,
): ActivityStartDeps["insertRunning"] {
  return async (userId, row) => {
    try {
      await create({ userId, ...row });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  };
}

/**
 * ライブアクティビティへ何を伝えるか。`started` は始めた記録をそのまま、`sync` は記録中の状態を
 * 読み直して合わせる（前の記録を締めたが自分では始めていない・結果未確定のとき。伝えないと
 * 締めた記録の表示が残る）。再送（replayed）は最初の要求が伝え済みなので送らない。
 */
export function liveActivityChangeFor(outcome: InternalStartOutcome): "started" | "sync" | null {
  if (outcome.kind === "reconciliation_required") return "sync";
  if (outcome.kind !== "done" || outcome.replayed) return null;
  if (outcome.result.status === "started") return "started";
  return outcome.result.saved ? "sync" : null;
}
