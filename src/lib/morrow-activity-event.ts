/**
 * 活動記録の開始・終了をMorrow（AI秘書）へ知らせる本文の組み立て（issue #1972）。
 * DB・外部APIには触れない純粋な計算。
 *
 * 送るのは種類コードと記録のidだけにする。活動名・メモなど利用者が書いた文字列は
 * 本文のどこにも入れない（種類の判定にだけ名前を使い、判定結果のコードだけを送る）。
 */

export type MorrowActivityKind = "sleep" | "work" | "travel" | "other";
export type MorrowActivityEventType = "activity.started" | "activity.stopped";

export type MorrowActivityEvent = {
  source: "yoteiflow";
  type: MorrowActivityEventType;
  eventId: string;
  occurredAt: string;
  ref: { kind: MorrowActivityKind; recordId: string };
};

const WORK_TITLE = "仕事";
const TRAVEL_TITLE = "移動";

/**
 * 記録の種類コード。睡眠は設定の睡眠の項目名と一致するもの（手動・睡眠モード連携とも同じ項目に入る）、
 * 移動は移動に紐づけた記録か「移動」の項目、仕事は「仕事」の項目。それ以外は other。
 */
export function classifyActivityKind(
  record: { title: string; travelId?: string | null },
  sleepTitle: string,
): MorrowActivityKind {
  const title = record.title.trim();
  if (title === sleepTitle.trim()) return "sleep";
  if (record.travelId || title === TRAVEL_TITLE) return "travel";
  if (title === WORK_TITLE) return "work";
  return "other";
}

/**
 * 記録のidは、進行中の行のidと開始時刻から決める。進行中の行は切り替えでidが使い回されるため、
 * 開始時刻を足して記録ごとに分ける。eventId は記録のidと開始・終了の別だけで決まるので、
 * 同じ出来事の再送は同じ eventId になる。
 */
export function buildMorrowActivityEvent(input: {
  type: MorrowActivityEventType;
  rowId: string;
  startedAt: Date;
  occurredAt: Date;
  kind: MorrowActivityKind;
}): MorrowActivityEvent {
  const recordId = `${input.rowId}:${input.startedAt.getTime()}`;
  return {
    source: "yoteiflow",
    type: input.type,
    eventId: `${recordId}:${input.type === "activity.started" ? "started" : "stopped"}`,
    occurredAt: input.occurredAt.toISOString(),
    ref: { kind: input.kind, recordId },
  };
}
