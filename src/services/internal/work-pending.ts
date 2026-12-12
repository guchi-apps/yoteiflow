import type { InternalPendingWorkRecord, InternalWorkTodo } from "@/types/internal-api";
import { workTodos, type WorkRecordItem, type WorkTodo } from "@/types/work";

const TODO_NAMES: Record<WorkTodo, InternalWorkTodo> = {
  preApplied: "pre_apply",
  postRegistered: "post_register",
};

/**
 * 未申請の勤務記録を内部API用の最小の形へ直す（issue #1973）。
 *
 * 何が未対応かは `workTodos()` のまま（`/api/work/alerts` と同じ判定）。ここで日付の規則を持たない。
 * メモ・場所・金額などは返さない。
 */
export function toInternalPendingWork(
  records: WorkRecordItem[],
  todayKey: string,
): InternalPendingWorkRecord[] {
  const result: InternalPendingWorkRecord[] = [];
  for (const record of records) {
    const todos = workTodos(record, todayKey);
    if (todos.length === 0) continue;
    result.push({
      id: record.id,
      kind: record.annualLeave ? "annual_leave" : "business_trip",
      startDate: record.startDate,
      endDate: record.endDate,
      todos: todos.map((todo) => TODO_NAMES[todo]),
      path: `/work?month=${record.startDate.slice(0, 7)}`,
    });
  }
  return result.sort((a, b) => a.startDate.localeCompare(b.startDate));
}
