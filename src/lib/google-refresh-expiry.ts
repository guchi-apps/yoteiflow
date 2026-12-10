/**
 * Google Calendar連携のリフレッシュトークンの失効予定時刻を、設定画面に出す文字列へ直す
 * （issue #1947）。表示は `UiSetting.timeZone` で固定し、サーバーとブラウザで描画をそろえる。
 */
export function formatRefreshExpiry(iso: string, timeZone: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone,
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}
