/**
 * 記録画面に出す項目の選び方（issue #2030・docs/spec.md §27）。
 *
 * 固定の4項目を同じ場所に置き、それ以外は直近に使った5件を並べる（3×3）。
 */
export const FIXED_ACTIVITY_NAMES = ["睡眠", "仕事", "風呂", "移動"];

/** 固定以外に並べる件数。固定4件と合わせて3×3になる。 */
export const ACTIVITY_HISTORY_SIZE = 5;

export function isFixedActivity(name: string): boolean {
  return FIXED_ACTIVITY_NAMES.includes(name);
}

type PresetRow = { name: string; lastUsedAt: Date | null; sortOrder: number; createdAt: Date };

/**
 * 出す順に並べて返す。固定は定義順、履歴は使った日時の新しい順。
 * 使った日時が無いもの（列を足す前からある項目）は、使ったものの後ろに従来の並び順で続ける。
 */
export function selectDisplayPresets<T extends PresetRow>(rows: T[]): T[] {
  const fixed = FIXED_ACTIVITY_NAMES.flatMap((name) => rows.filter((row) => row.name === name));
  const history = rows
    .filter((row) => !isFixedActivity(row.name))
    .sort(
      (a, b) =>
        (b.lastUsedAt?.getTime() ?? 0) - (a.lastUsedAt?.getTime() ?? 0) ||
        a.sortOrder - b.sortOrder ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    )
    .slice(0, ACTIVITY_HISTORY_SIZE);
  return [...fixed, ...history];
}
