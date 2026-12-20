import type { Prisma } from "@prisma/client";

import {
  FIXED_ACTIVITY_NAMES,
  isFixedActivity,
  selectDisplayPresets,
} from "@/lib/activity-presets";
import { db } from "@/lib/db";
import type { ActivityPresetItem } from "@/types/activity";

/**
 * 表示順。sortOrder が同じ行でも並びが入れ替わらないよう、作成順を第二の基準にする
 * （google-calendar/settings.ts の SETTING_ORDER と同じ考え方）。
 */
const PRESET_ORDER: Prisma.ActivityPresetOrderByWithRelationInput[] = [
  { sortOrder: "asc" },
  { createdAt: "asc" },
];

/** 選択肢の名前の上限。VARCHAR(191) に収め、カレンダーの枠でも読める長さに留める。 */
export const ACTIVITY_NAME_MAX_LENGTH = 40;

/**
 * 記録画面に出す項目（固定4件＋直近の5件）を返す。固定の項目が無ければ作ってから返す。
 *
 * 固定の項目も行として持つのは、アイコン・iOSのコントロール・内部APIがIDで扱うため。
 * 並行に呼ばれても二重に増えないよう、一意制約（userId + name）に任せて skipDuplicates で足す。
 */
export async function listActivityPresets(userId: string): Promise<ActivityPresetItem[]> {
  let rows = await db.activityPreset.findMany({ where: { userId }, orderBy: PRESET_ORDER });
  const missing = FIXED_ACTIVITY_NAMES.filter((name) => !rows.some((row) => row.name === name));

  if (missing.length > 0) {
    await db.activityPreset.createMany({
      data: missing.map((name) => ({ userId, name, sortOrder: FIXED_ACTIVITY_NAMES.indexOf(name) })),
      skipDuplicates: true,
    });
    rows = await db.activityPreset.findMany({ where: { userId }, orderBy: PRESET_ORDER });
  }

  return selectDisplayPresets(rows).map(toItem);
}

/** 出している項目と同じ選び方の読み取り専用版。推測・通知・件数の表示に使う（何も書き込まない）。 */
export async function listDisplayPresets(userId: string): Promise<ActivityPresetItem[]> {
  const rows = await db.activityPreset.findMany({ where: { userId }, orderBy: PRESET_ORDER });
  return selectDisplayPresets(rows).map(toItem);
}

/**
 * 記録を始めた項目を履歴に残す（自由記述の名前はここで項目になる）。固定の項目は何もしない。
 * 記録そのものは始まっているため、失敗してもログに残すだけにする。
 */
export async function recordActivityUse(userId: string, name: string): Promise<void> {
  if (isFixedActivity(name)) return;
  try {
    const lastUsedAt = new Date();
    await db.activityPreset.upsert({
      where: { userId_name: { userId, name } },
      create: { userId, name, lastUsedAt },
      update: { lastUsedAt },
    });
  } catch (error) {
    console.error("[dayspan] failed to record activity history:", error);
  }
}

/** 同じ名前の項目が（画面に出ていないものも含めて）あるか。 */
export async function hasActivityPresetName(
  userId: string,
  name: string,
  exceptId: string,
): Promise<boolean> {
  const found = await db.activityPreset.findFirst({
    where: { userId, name, id: { not: exceptId } },
    select: { id: true },
  });
  return found !== null;
}

/** 固定の項目か。名前の変更・削除を断るのに使う。 */
export async function isFixedActivityPreset(userId: string, presetId: string): Promise<boolean> {
  const preset = await db.activityPreset.findFirst({
    where: { id: presetId, userId },
    select: { name: true },
  });
  return preset !== null && isFixedActivity(preset.name);
}

/** 選択肢の名前を変える。他ユーザーの行を触れないよう userId で必ず絞る。 */
export async function updateActivityPreset(
  userId: string,
  presetId: string,
  input: { name?: string; icon?: string | null },
): Promise<ActivityPresetItem | null> {
  const result = await db.activityPreset.updateMany({
    where: { id: presetId, userId },
    data: {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.icon === undefined ? {} : { icon: input.icon }),
    },
  });
  if (result.count === 0) return null;

  const updated = await db.activityPreset.findUnique({ where: { id: presetId } });
  return updated ? toItem(updated) : null;
}

/**
 * 項目名 → アイコンキーの写像（カレンダー用・読み取り専用）。
 *
 * `listActivityPresets` は固定の項目が無いと書き込むため、カレンダーを開くだけの経路からは
 * 呼ばない。項目が無い利用者でも表示は変わらない（resolveActivityIcon が名前から既定を引く）。
 */
export async function listActivityPresetIcons(userId: string): Promise<Record<string, string>> {
  const rows = await db.activityPreset.findMany({
    where: { userId, icon: { not: null } },
    select: { name: true, icon: true },
  });
  return Object.fromEntries(rows.flatMap((row) => (row.icon ? [[row.name, row.icon]] : [])));
}

export async function deleteActivityPreset(userId: string, presetId: string): Promise<boolean> {
  const result = await db.activityPreset.deleteMany({ where: { id: presetId, userId } });
  return result.count > 0;
}

function toItem(preset: {
  id: string;
  name: string;
  icon: string | null;
}): ActivityPresetItem {
  return { id: preset.id, name: preset.name, icon: preset.icon };
}
