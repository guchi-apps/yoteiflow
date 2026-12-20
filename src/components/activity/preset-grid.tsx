import { History } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ACTIVITY_ICONS, resolveActivityIcon } from "@/lib/activity-icons";
import type { ActivityPresetItem } from "@/types/activity";

/**
 * 記録を始める項目の3×3（issue #2030）。記録画面と下部ナビの長押しシートで使う。
 *
 * 押す対象は指の幅で確保し、3列でも名前が切れにくいようにアイコンを名前の上に置く。
 */
export function ActivityPresetGrid({
  presets,
  currentTitle,
  disabled,
  onSelect,
}: {
  presets: ActivityPresetItem[];
  /** 記録中の項目名。同じものを押しても始め直すだけになるため押せなくする。 */
  currentTitle: string | undefined;
  disabled: boolean;
  onSelect: (preset: ActivityPresetItem) => void;
}) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {presets.map((preset) => {
        const current = currentTitle === preset.name;
        const key = resolveActivityIcon(preset.name, preset.icon);
        const Icon = key ? ACTIVITY_ICONS[key] : History;

        return (
          // `has-[>svg]:px-1.5` は Button の既定サイズの `has-[>svg]:pl-4` を打ち消すため。
          // `px-1.5` だけでは左が16pxのまま残り、中身が中央より右へ寄る（issue #2038）。
          <Button
            key={preset.id}
            variant={current ? "secondary" : "outline"}
            className="type-title-small h-20 min-w-0 flex-col justify-center gap-1.5 rounded-lg px-1.5 has-[>svg]:px-1.5"
            disabled={disabled || current}
            onClick={() => onSelect(preset)}
          >
            <Icon aria-hidden className="size-5 shrink-0" />
            <span className="w-full truncate text-center">{preset.name}</span>
          </Button>
        );
      })}
    </div>
  );
}
