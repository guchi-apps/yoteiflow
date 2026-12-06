/**
 * ウィジェットの予定APIが受ける `date` クエリの検証（issue #1881・Apple Watchのアプリが日ごとに読む）。
 *
 * 指定できるのは今日の前後 `WIDGET_SCHEDULE_DATE_RANGE_DAYS` 日まで。取得結果は「ユーザー×日付」で
 * 3分持ち回すため、範囲を絞らないと任意の日付ぶんのエントリとGoogleへの問い合わせが増える。
 */
export const WIDGET_SCHEDULE_DATE_RANGE_DAYS = 7;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayNumber(key: string): number | null {
  const match = DATE_PATTERN.exec(key);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  // 2月30日のような実在しない日付は、Dateが繰り上げるため往復で一致しない
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return Math.floor(date.getTime() / 86_400_000);
}

/** 未指定は今日。形式・実在・範囲のどれかが外れたら null（呼び出し側が400にする）。 */
export function resolveScheduleDate(param: string | null, todayKey: string): string | null {
  if (param === null) return todayKey;
  const target = dayNumber(param);
  const today = dayNumber(todayKey);
  if (target === null || today === null) return null;
  return Math.abs(target - today) <= WIDGET_SCHEDULE_DATE_RANGE_DAYS ? param : null;
}
