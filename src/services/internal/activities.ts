import { isoToLocalInput, localInputToIso } from "@/components/calendar/datetime-fields";
import { addDays, dateKeyDiffDays, isRealDateKey, parseDateKey, toDateKey } from "@/lib/calendar-range";
import type { EventWriteInput, GoogleEvent } from "@/services/google-calendar/events";
import type {
  InternalActivityRecord,
  InternalRunningActivity,
  InternalUpdateActivityRecordRequest,
} from "@/types/internal-api";

/**
 * 活動記録の内部API（`/api/internal/activities/*`・issue #1792）の入力の解釈と整形。
 * 外部I/Oを持たない純粋関数だけを置く。
 */

/** 過去の記録を1回で一覧できる日数の上限（予定の内部参照APIと同じ）。 */
export const MAX_RECORD_DAYS = 31;

/** `from` を省いたときに遡る日数（`to` を含めて1週間）。 */
const DEFAULT_RECORD_DAYS = 7;

/** 未来でも「いま」として受ける幅（ミリ秒）。記録中の操作（`resolveRecordTime`）と同じ。 */
const FUTURE_TOLERANCE_MS = 60_000;

const LOCAL_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d$/;

/**
 * 設定タイムゾーンの壁時計 `YYYY-MM-DDTHH:mm` を時刻へ直す。形が違えば null。
 *
 * 呼び出し元にオフセット付きのISOを組み立てさせないのは、サーバーのローカル時刻（UTC）で
 * 組み立てた値が9時間ずれる事故を呼び出し元の数だけ起こさないため。
 */
export function parseLocalDateTime(value: unknown, timeZone: string): Date | null {
  if (typeof value !== "string") return null;
  const match = LOCAL_DATE_TIME.exec(value);
  if (!match || !isRealDateKey(match[1])) return null;
  return new Date(localInputToIso(value, timeZone));
}

export function toInternalRunning(
  running: { title: string; startedAt: string },
  timeZone: string,
): InternalRunningActivity {
  return {
    title: running.title,
    startedAt: running.startedAt,
    startedAtLocal: isoToLocalInput(running.startedAt, timeZone),
  };
}

/** 保存先カレンダーの予定を記録の形へ直す。終日の予定は活動記録ではないため null。 */
export function toInternalActivityRecord(
  event: GoogleEvent,
  calendarId: string,
  timeZone: string,
): InternalActivityRecord | null {
  const start = event.start?.dateTime;
  const end = event.end?.dateTime;
  if (!start || !end) return null;

  return {
    id: event.id,
    calendarId,
    title: (event.summary ?? "").trim(),
    start,
    end,
    startLocal: isoToLocalInput(start, timeZone),
    endLocal: isoToLocalInput(end, timeZone),
    minutes: Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000),
  };
}

export type RecordRange =
  | { ok: true; from: string; to: string; timeMin: string; timeMax: string }
  | { ok: false; error: string };

/** 一覧の期間（両端を含む日付）。省略時は今日までの1週間。 */
export function parseRecordRange(
  from: string | null,
  to: string | null,
  todayKey: string,
  timeZone: string,
): RecordRange {
  for (const value of [from, to]) {
    if (value !== null && !isRealDateKey(value)) {
      return { ok: false, error: "from and to must be valid dates in YYYY-MM-DD format" };
    }
  }

  const last = to ?? todayKey;
  const first = from ?? toDateKey(addDays(parseDateKey(last), 1 - DEFAULT_RECORD_DAYS));
  const days = dateKeyDiffDays(first, last) + 1;
  if (days < 1 || days > MAX_RECORD_DAYS) {
    return { ok: false, error: `the range must be between 1 and ${MAX_RECORD_DAYS} days` };
  }

  const next = toDateKey(addDays(parseDateKey(last), 1));
  return {
    ok: true,
    from: first,
    to: last,
    timeMin: localInputToIso(`${first}T00:00`, timeZone),
    timeMax: localInputToIso(`${next}T00:00`, timeZone),
  };
}

export type RecordMergeResult =
  | { ok: true; input: EventWriteInput }
  | { ok: false; status: 400 | 409; error: string; message: string };

/**
 * 過去の記録へ、送られた項目だけを重ねて更新の入力を作る。
 *
 * 予定の内部更新（`mergeInternalEventUpdate`）を使わないのは、あちらが時刻を分へ切り詰めるため。
 * 記録は秒まで持っており、項目名だけを直したのに時刻が動いたり、1分未満の記録が
 * 「終了が開始より後でない」で直せなくなったりする。送られなかった時刻は今の値のまま返す。
 */
export function mergeActivityRecordUpdate(
  existing: GoogleEvent,
  body: InternalUpdateActivityRecordRequest,
  options: { timeZone: string; now: Date; maxTitleLength: number },
): RecordMergeResult {
  const { timeZone, now, maxTitleLength } = options;

  if (existing.recurrence?.length) {
    return fail(409, "recurring_master_unsupported", "繰り返しの元の予定は直せません。");
  }
  const currentStart = existing.start?.dateTime;
  const currentEnd = existing.end?.dateTime;
  if (!currentStart || !currentEnd) {
    return fail(409, "not_activity_record", "時刻の無い予定は活動記録ではありません。");
  }

  if (body.title === undefined && body.start === undefined && body.end === undefined) {
    return fail(400, "nothing_to_update", "title・start・end のいずれかを指定してください。");
  }

  const title =
    body.title === undefined
      ? (existing.summary ?? "").trim()
      : typeof body.title === "string"
        ? body.title.trim()
        : "";
  if (body.title !== undefined && !title) {
    return fail(400, "invalid_title", "項目名を空にはできません。");
  }
  if (body.title !== undefined && title.length > maxTitleLength) {
    return fail(400, "title_too_long", `項目名は${maxTitleLength}文字以内にしてください。`);
  }

  const times = { start: currentStart, end: currentEnd };
  for (const field of ["start", "end"] as const) {
    if (body[field] === undefined) continue;
    const parsed = parseLocalDateTime(body[field], timeZone);
    if (!parsed) {
      return fail(400, "invalid_time", `${field} は YYYY-MM-DDTHH:mm で指定してください。`);
    }
    if (parsed.getTime() - now.getTime() > FUTURE_TOLERANCE_MS) {
      return fail(400, "future_time", "記録に未来の時刻は指定できません。");
    }
    times[field] = parsed.toISOString();
  }

  if (new Date(times.end).getTime() <= new Date(times.start).getTime()) {
    return fail(400, "end_before_start", "終了は開始より後の時刻にしてください。");
  }

  return {
    ok: true,
    input: { title, allDay: false, start: times.start, end: times.end, timeZone },
  };
}

function fail(status: 400 | 409, error: string, message: string): RecordMergeResult {
  return { ok: false, status, error, message };
}
