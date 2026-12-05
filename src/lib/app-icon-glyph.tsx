/**
 * アプリアイコンの配色。favicon・apple-icon・PWAアイコンの5箇所で同じ色を使うため、
 * 各ファイルへ直接書かず、ここを一次情報源にする。
 *
 * 背景はアプリのテーマ色（globals.css の --md-primary）と同じ紫にする。ログイン画面の
 * 「Googleでログイン」ボタンと同じ色で、manifest の background_color とも揃う。
 * （theme_color はステータスバーの領域の色で、ヘッダーの色に合わせている・issue #696）
 * 図柄は白。この紫（M3 Expressive へ更新したインディゴ・issue #705）と白のコントラストは6.4:1あり、32pxのfaviconでも枠が背景に沈まない。
 * 背景を淡い色に変える場合は、白のままだとコントラストが3.0を割るため図柄側も暗い色に戻す。
 */
export const APP_ICON_BACKGROUND = "#544fc1";
export const APP_ICON_FOREGROUND = "#ffffff";

/**
 * YoteiFlowのアプリアイコン（issue #1861の「Y Merge」案。原本は assets/brand/yoteiflow-icon.svg）。
 * 頭文字のYを2本の流れが合流する形にし、暖色の点で「いま」の予定を示す。
 *
 * 既定は背景を含めず図柄だけを描く。呼び出し側が APP_ICON_BACKGROUND の面に置く（起動画面）。
 * `tile` を付けると、同じ紫の角丸の器ごと描く（ワードマークのように地が紫でない場所）。
 * 図柄の座標は原本の256のviewBoxのまま。ファイルの書き出し（PNG）は原本SVGから
 * scripts/generate-brand-assets.sh が行うため、ここを変えたら原本とそろえること。
 */
export function AppIconGlyph({ size, tile = false }: { size: number; tile?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" aria-hidden="true">
      {tile && <rect width="256" height="256" rx="56" fill={APP_ICON_BACKGROUND} />}
      <g fill="none" strokeWidth="32" strokeLinecap="round">
        <path d="M184 68C184 108 128 104 128 144" stroke="#CFC8F8" />
        <path d="M72 68C72 108 128 104 128 144V192" stroke={APP_ICON_FOREGROUND} />
      </g>
      <circle cx="184" cy="68" r="22" fill="#F2BA8B" />
    </svg>
  );
}
