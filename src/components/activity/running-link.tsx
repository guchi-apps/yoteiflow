"use client";

import { ChevronRight, Link2 } from "lucide-react";
import { useState } from "react";

import { isoToLocalInput } from "@/components/calendar/datetime-fields";
import { EventPickerDialog } from "@/components/calendar/event-picker-dialog";
import { TravelDetailDialog } from "@/components/calendar/travel-detail-dialog";
import { QuickEventSheet, toQuickEventDraft } from "@/components/calendar/quick-event-sheet";
import { readErrorMessage } from "@/components/calendar/response-error";
import { OFFLINE_WRITE_MESSAGE } from "@/components/offline/offline-notice";
import { Button } from "@/components/ui/button";
import type { RunningActivityItem, RunningLink } from "@/types/activity";
import type { WritableCalendar } from "@/types/calendar";
import type { TravelItem } from "@/types/calendar";

import { useRunningLink } from "./use-running-link";

/**
 * 記録中カードの紐づけ欄（issue #1839・docs/spec.md §27）。
 *
 * 記録を止めずに、既存の予定・移動を選ぶか、新しい予定を作って紐づける。
 * 紐づけは停止した時点でサーバーが確定するため、どこから止めても紐づく。
 */
export function RunningLinkField({
  running,
  timeZone,
  weekStartsOn,
  offline,
}: {
  running: RunningActivityItem;
  timeZone: string;
  weekStartsOn: number;
  offline: boolean;
}) {
  const { link, loaded, busy, error, save } = useRunningLink(running.startedAt, offline);
  const [picking, setPicking] = useState(false);
  // 新しい予定の入力。開いた時点の記録へ紐づけるため、開始時刻も持つ。
  const [creating, setCreating] = useState<{
    startedAt: string;
    calendars: WritableCalendar[];
  } | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  // 紐づけた移動の表示画面（issue #2004）。開くたびに1件取り直す。
  const [viewingTravel, setViewingTravel] = useState<TravelItem | null>(null);
  const [openingTravel, setOpeningTravel] = useState(false);

  const openTravel = async (travelId: string) => {
    setOpeningTravel(true);
    setCreateError(null);
    try {
      const response = await fetch(`/api/travels/${encodeURIComponent(travelId)}`);
      if (!response.ok) {
        setCreateError(await readErrorMessage(response, "移動を取得できませんでした。"));
        return;
      }
      const { travel } = (await response.json()) as { travel: TravelItem };
      setViewingTravel(travel);
    } catch {
      setCreateError("通信できませんでした。");
    } finally {
      setOpeningTravel(false);
    }
  };

  const openCreate = async () => {
    setPicking(false);
    setCreateError(null);
    const startedAt = running.startedAt;
    try {
      const response = await fetch("/api/quick-event");
      if (!response.ok) {
        setCreateError(await readErrorMessage(response, "カレンダーを取得できませんでした。"));
        return;
      }
      const data = (await response.json()) as {
        calendars: WritableCalendar[];
        activityCalendarId?: string | null;
      };
      // 活動記録の保存先へ作ると実績の記録として扱われ、紐づけ先にできない
      const calendars = data.calendars.filter(
        (calendar) => calendar.calendarId !== data.activityCalendarId,
      );
      if (calendars.length === 0) {
        setCreateError("予定を作れるカレンダーがありません。");
        return;
      }
      setCreating({ startedAt, calendars });
    } catch {
      setCreateError("通信できませんでした。");
    }
  };

  const startLocal = creating ? isoToLocalInput(creating.startedAt, timeZone) : "";
  const disabled = offline || busy || !loaded;
  const message = createError ?? error;

  return (
    <div className="flex flex-col gap-1.5 border-t border-on-primary-container/20 pt-3">
      {link ? (
        <>
          <div className="flex items-center gap-1 type-body-small">
            <Link2 className="size-3.5" aria-hidden />
            紐づける{link.kind === "travel" ? "移動" : "予定"}
          </div>
          {link.kind === "travel" ? (
            <button
              type="button"
              disabled={offline || openingTravel}
              onClick={() => void openTravel(link.travelId)}
              className="flex items-center gap-2 rounded-md border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 text-left text-on-surface disabled:opacity-60"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{link.title || "（無題の予定）"}</span>
                <span className="type-body-small text-on-surface-variant">
                  {span(link, timeZone)}
                </span>
              </span>
              <ChevronRight className="size-4 shrink-0 opacity-70" aria-hidden />
            </button>
          ) : (
            <div className="flex flex-col rounded-md border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 text-on-surface">
              <span className="truncate">{link.title || "（無題の予定）"}</span>
            </div>
          )}
          <div className="flex justify-between gap-2">
            <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setPicking(true)}>
              付け替える…
            </Button>
            <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void save(null)}>
              紐づけを外す
            </Button>
          </div>
          <p className="type-body-small">停止すると、この記録が紐づきます。</p>
        </>
      ) : (
        <Button variant="outline" disabled={disabled} onClick={() => setPicking(true)}>
          <Link2 className="size-4" aria-hidden />
          予定・移動と紐づける…
        </Button>
      )}
      {offline && <p className="type-body-small">{OFFLINE_WRITE_MESSAGE}</p>}
      {message && (
        <p className="type-body-small text-destructive" role="alert">
          {message}
        </p>
      )}

      {viewingTravel && (
        <TravelDetailDialog
          travel={viewingTravel}
          timeZone={timeZone}
          readOnly={offline}
          viewOnly
          onClose={() => setViewingTravel(null)}
          onEdit={() => setViewingTravel(null)}
          onDeleted={() => setViewingTravel(null)}
          weekStartsOn={weekStartsOn}
        />
      )}

      {picking && (
        <EventPickerDialog
          timeZone={timeZone}
          weekStartsOn={weekStartsOn}
          title="紐づける予定・移動を選ぶ"
          description={`記録中の「${running.title}」がどの予定の実績かを選びます。`}
          initialDate={isoToLocalInput(running.startedAt, timeZone).slice(0, 10)}
          createNew={{ label: "新しい予定を作る", onClick: () => void openCreate() }}
          onCancel={() => setPicking(false)}
          onSelect={(item) => {
            setPicking(false);
            void save(
              item.travelId
                ? { kind: "travel", travelId: item.travelId }
                : {
                    kind: "event",
                    calendarId: item.calendarId,
                    eventId: item.eventId,
                    title: item.title,
                  },
            );
          }}
        />
      )}

      {creating && (
        <QuickEventSheet
          draft={toQuickEventDraft(
            startLocal.slice(0, 10),
            Number(startLocal.slice(11, 13)) * 60 + Number(startLocal.slice(14, 16)),
          )}
          calendars={creating.calendars}
          timeZone={timeZone}
          saveLabel="保存して紐づける"
          onClose={() => setCreating(null)}
          onSaved={(_touched, change) => {
            setCreating(null);
            if (change?.type !== "upsert") {
              setCreateError("予定は作成しましたが紐づけできませんでした。一覧から選んでください。");
              return;
            }
            void save(
              {
                kind: "event",
                calendarId: change.item.calendarId,
                eventId: change.item.id,
                title: change.item.title,
              },
              creating.startedAt,
            );
          }}
        />
      )}
    </div>
  );
}

/** 「12/4 06:38–07:01」 */
function span(link: Extract<RunningLink, { kind: "travel" }>, timeZone: string): string {
  const start = isoToLocalInput(link.start, timeZone);
  const end = isoToLocalInput(link.end, timeZone);
  return `${Number(start.slice(5, 7))}/${Number(start.slice(8, 10))} ${start.slice(11, 16)}–${end.slice(11, 16)}`;
}
