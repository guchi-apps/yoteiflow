"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { addDays, parseDateKey, toDateKey, weekMonthKey, weeksBetween } from "@/lib/calendar-range";
import { placeDisplayName } from "@/lib/place-text";
import { cn } from "@/lib/utils";
import {
  EVENT_OUTCOME_KIND_LABELS,
  TRAVEL_MODE_LABELS,
  type CalendarEventItem,
  type CalendarItem,
  type ReminderItem,
  type TaskEventLinkItem,
  type TaskItem,
  type TravelItem,
} from "@/types/calendar";
import type { TagOption } from "@/services/notion/tag-options";
import type { WorkRecordItem } from "@/types/work";
import { dayTone, weekdayOnlyTone } from "@/lib/day-tone";

import { tintedEventColors } from "./calendar-color";
import { EventOutcomeMark } from "./event-outcome-mark";
import {
  isAllDayItem,
  reminderAnnualYearLabel,
  reminderAnnualYearShortLabel,
  taskOccurrenceCalendarDate,
  taskFieldsInFrame,
  taskOccurrences,
  type CalendarDateUtils,
  type TaskDateField,
} from "./item-layout";
import { ReminderMark } from "./reminder-mark";
import { TaskCheckMark } from "./task-check-mark";
import { taskLinkForField, taskLinkTargetedLabel } from "./task-link-label";
import { TaskStageMark } from "./task-stage-mark";
import { TravelMark } from "./travel-mark";
import { useLongPress } from "./use-long-press";
import { useScrollbarGutter } from "./use-scrollbar-gutter";
import { useWeekZoom } from "./use-week-zoom";
import { WorkPlaceChip, workRecordsByDate } from "./work-place-chip";

const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];

// 時間グリッドのピンチ（use-time-zoom.ts）は、始まった時点で掴みかけの予定ドラッグを
// 取りやめるために onPinchStart を使う。月表示にドラッグは無いため何もしない。
const NOOP = () => {};

// 週の高さは、1日・3日表示の時間幅と同じく2本指のピンチで変えられる（use-week-zoom.ts）。
// 全ての週に同じ高さを一律に適用するため、週をまたいで窓を張り直しても、通し位置
// （絶対週インデックス）と高さの掛け算のままスクロール位置が求まる。

// 帯を置ける段数。段の高さ（18/19px）に応じて動的に計算する。
// ピンチで高さを変えたときに表示できるアイテムを増やすため、weekHeight に応じて
// 計算可能な段数を使う。配置計算（layoutByWeek）は memoized なので、
// weekHeight が変わらない限りピンチ中に再計算は走らない。
function calculateLanes(weekHeight: number): number {
  // 各段の高さ（クラスで auto-rows-[18px] または auto-rows-[19px]）
  const itemHeight = 18;
  // 日付ボタン（h-7 sm:h-6 = 28px/24px）+ 下余白（0.5 or 1 = 2/4px）+ 上余白
  // の合計約32-36px。保守性のため、固定値ではなく計算ベースで求める。
  const reservedHeight = 36;
  // 利用可能な高さから、表示可能な段数を計算する
  const availableHeight = weekHeight - reservedHeight;
  const maxLanes = Math.max(1, Math.floor(availableHeight / itemHeight));
  // 最初は3段が目安（既定の見た目）だが、拡大されたら段数を増やす
  return maxLanes;
}

function lanesForHeight(weekHeight: number): number {
  return calculateLanes(weekHeight);
}

/**
 * 週の中での1本ぶんの帯。日をまたぐ予定は、週の境界で切って週ごとに1本にする。
 * 週をまたぐ側の端は continuesBefore / continuesAfter で「まだ続く」ことを示す。
 */
type WeekSegment = {
  item: CalendarItem;
  /** タスクのとき、期限と予定日のどちらの枠か（docs/spec.md §5）。 */
  taskField?: TaskDateField;
  /** 週の中の列（0〜6） */
  column: number;
  /** 何列ぶんか（1〜7） */
  span: number;
  /** 上から何段目に置くか */
  lane: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
};

type WeekLayout = {
  segments: WeekSegment[];
  /** 列ごとの、段に入りきらなかった件数 */
  hiddenByColumn: number[];
};

/** 日をまたぐ予定・終日予定を先に、上の段へ置く。時刻のある予定はその下を埋める。 */
function isBar(segment: { item: CalendarItem; taskField?: TaskDateField; span: number }): boolean {
  return segment.span > 1 || isAllDayItem(segment.item, segment.taskField);
}

// サーバー描画では useLayoutEffect は動かず警告になる。スクロール位置の補正は
// 画面に出る前に済ませないとガタつくため、ブラウザでだけレイアウト効果を使う。
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// 読み込み中に見せる帯。実際の予定と同じ位置・同じ高さに置き、埋まったときに形が動かないようにする。
const PENDING_BARS = [
  { column: 1, span: 3, lane: 1 },
  { column: 5, span: 2, lane: 2 },
];

function clampWeekIndex(index: number, length: number): number {
  return Math.min(Math.max(index, 0), length - 1);
}

const VOID_BACKGROUND_IMAGE = [
  "linear-gradient(to bottom, transparent calc(100% - 1px), var(--color-outline-variant) 0)",
  "linear-gradient(to right, transparent calc(100% - 1px), var(--color-outline-variant) 0)",
].join(", ");

/**
 * 窓の外側に置く余白。まだ日付を並べていない範囲。
 *
 * 何も描かないと、勢いよくスクロールして窓の先へ出たときにカレンダーが途切れて見える。
 * 週と日の区切り線だけを背景で描き、日付の入っていないカレンダーとして見せる。
 * 区切り線の間隔は週の高さで決まるため、ピンチで高さが変わるたびに求め直す。
 */
function voidStyle(weekHeight: number): CSSProperties {
  return {
    backgroundImage: VOID_BACKGROUND_IMAGE,
    backgroundSize: `100% ${weekHeight}px, calc(100% / 7) 100%`,
  };
}

export function ContinuousMonthView({
  weeks,
  events,
  tasks,
  reminders,
  travels,
  workRecords,
  workPlaceOptions,
  holidayCalendarIds,
  weekStartsOn,
  utils,
  scrollTarget,
  pendingMonths,
  virtual,
  onVisibleMonthChange,
  onVisibleWeekChange,
  onSelectDay,
  onQuickAdd,
  onOpenEvent,
  onOpenTask,
  onOpenReminder,
  onOpenTravel,
}: {
  weeks: string[][];
  events: CalendarEventItem[];
  tasks: TaskItem[];
  reminders: ReminderItem[];
  travels: TravelItem[];
  /** その日の勤務場所（docs/spec.md §34）。帯ではなく日付の見出しに添える。 */
  workRecords: WorkRecordItem[];
  /** 勤務場所の選択肢。色を引くためだけに使う。 */
  workPlaceOptions: TagOption[];
  /**
   * 祝日として扱うカレンダー（issue #699）。ここに入っている予定は、週の帯で
   * 他の予定より上（最上部）に並べる。
   */
  holidayCalendarIds: ReadonlySet<string>;
  weekStartsOn: number;
  utils: CalendarDateUtils;
  /**
   * 位置合わせの指示。同じ指定を続けても効くよう nonce を持たせる。
   * day を指定するとその日を含む週へ、無指定なら month の最初の週へ合わせる。
   */
  scrollTarget: { month: string; day?: string; nonce: number };
  /** まだ取得できていない月。予定が無いのか読み込み中なのかを描き分けるために使う。 */
  pendingMonths: ReadonlySet<string>;
  /**
   * スクロールできる範囲。weeks（描く窓）より広く、その外側は日付を並べない余白になる。
   *
   * 窓を張り直しても、余白が同じぶん増減して各週の位置を据え置く。位置が動かないので、
   * スクロールの最中に張り直しても見ていた場所がずれない。
   */
  virtual: { firstWeekKey: string; weekCount: number };
  onVisibleMonthChange: (monthKey: string) => void;
  /**
   * 画面中央にある週が変わったとき。
   * 表示形式を切り替える操作の起点にする週なので、上端ではなく中央を採る。
   */
  onVisibleWeekChange: (weekKey: string) => void;
  onSelectDay: (dateKey: string) => void;
  /** その日に予定を足す。指・ペンでの長押しから呼ばれる。 */
  onQuickAdd: (dateKey: string) => void;
  onOpenEvent: (event: CalendarEventItem) => void;
  onOpenTask: (task: TaskItem) => void;
  onOpenReminder: (reminder: ReminderItem) => void;
  onOpenTravel: (travel: TravelItem) => void;
}) {
  // ピンチ直後に残るclickやピンチ中の長押しを無視するためのフラグ。use-week-zoom.ts の
  // consumePinchClick を、長押しタイマーの発火時にも古い判定値を読まないようrefで持つ
  // （タイマーはpointerdown時点のonLongPressを掴んだまま数百ms後に発火するため、
  // useCallbackの依存越しに渡すと発火時点の最新のピンチ状態を読めない）。
  const consumePinchClickRef = useRef<() => boolean>(() => false);

  // 日のセルは、押せばその日の時間グリッドへ移り、長押しならその日へ予定を足す。
  const dayPress = useLongPress<string>({
    onPress: (dateKey) => {
      if (!consumePinchClickRef.current()) onSelectDay(dateKey);
    },
    onLongPress: (dateKey) => {
      if (!consumePinchClickRef.current()) onQuickAdd(dateKey);
    },
  });

  const { weekHeight, scrollRef, consumePinchClick, resizeAxisRef } = useWeekZoom({
    onPinchStart: NOOP,
  });
  useIsomorphicLayoutEffect(() => {
    consumePinchClickRef.current = consumePinchClick;
  });

  const scrollbarGutter = useScrollbarGutter(scrollRef);
  const visibleMonthRef = useRef(scrollTarget.month);
  const visibleWeekRef = useRef(weeks[0][0]);
  const [todayKey] = useState(() => utils.todayKey());

  /*
   * 画面の先頭にある週。並びの中の位置ではなく、余白も含めた通し位置（absIndex）で覚える。
   *
   * 窓を張り直しただけなら通し位置は変わらないため、書き戻しは何もせずに済む。
   * サーバー描画のあと余白を出すときのように、通し位置そのものが動いたときだけ戻す。
   */
  const anchorRef = useRef<{ weekKey: string; absIndex: number; offset: number } | null>(null);
  const appliedTargetRef = useRef(-1);

  /*
   * 余白はブラウザでだけ出す。
   *
   * サーバー描画の時点で余白を入れると、まだ位置合わせが走っていない（scrollTop が 0 の）
   * 画面には余白だけが映り、カレンダーが空に見える。最初の描画は窓だけにしておく。
   */
  const [spacersReady, setSpacersReady] = useState(false);
  useIsomorphicLayoutEffect(() => setSpacersReady(true), []);

  /**
   * 並べたものの高さ方向の座標。先頭週（originWeekKey）から数えた通し番号で位置を決める。
   *
   * 窓ではなくこの座標で見ている場所を求めるため、余白の奥まで一気に飛ばされても、
   * そこがどの月かを一度で言い当てられる（窓の端で頭打ちにすると、窓が追いつくまで
   * 何度も張り直すことになる）。
   */
  // 日付の見出しに添える勤務場所（docs/spec.md §34）。出張は期間の全ての日にかかるため、
  // 日付キーから引ける形にしておく。週ごとの描き直しで毎回組み立て直さない。
  const workByDate = useMemo(() => workRecordsByDate(workRecords), [workRecords]);

  const geometry = useMemo(() => {
    const lead = spacersReady ? weeksBetween(virtual.firstWeekKey, weeks[0][0]) : 0;

    // 余白の外まで動いた場合（何年も指で送り続けたとき）は、余白を諦めて窓だけを描く。
    if (lead < 0 || lead + weeks.length > virtual.weekCount) {
      return { originWeekKey: weeks[0][0], totalWeeks: weeks.length, lead: 0 };
    }

    return {
      originWeekKey: spacersReady ? virtual.firstWeekKey : weeks[0][0],
      totalWeeks: spacersReady ? virtual.weekCount : weeks.length,
      lead,
    };
  }, [spacersReady, virtual, weeks]);

  const trail = geometry.totalWeeks - geometry.lead - weeks.length;

  /*
   * 通知先は ref 越しに呼ぶ。
   *
   * これらは呼び出し側で毎回作り直される。そのまま useCallback / 効果の依存に入れると、
   * 画面のどこかが再描画されるたびに位置合わせの効果まで走り、スクロールの最中に
   * scrollTop を書き戻して指の動きと競合する。
   */
  const notifyRef = useRef({ onVisibleMonthChange, onVisibleWeekChange });
  useIsomorphicLayoutEffect(() => {
    notifyRef.current = { onVisibleMonthChange, onVisibleWeekChange };
  });

  /**
   * 週ごとの配置を先に決めておく。
   *
   * 日ごとに全アイテムを走査すると、表示日数×アイテム数の突き合わせが描画のたびに走る。
   * 月表示は前後2ヶ月ぶんを並べるため、ダイアログを開くだけの再描画でも同じ計算をやり直し、
   * 操作が返ってこなくなる。予定とタスクが変わったときだけ組み直す。
   */
  const layoutByWeek = useMemo<WeekLayout[]>(() => {
    const lanes = lanesForHeight(weekHeight);
    // 日付キーから「何週目の何列目か」を引けるようにする。
    const position = new Map<string, [number, number]>();
    weeks.forEach((week, weekIndex) => {
      week.forEach((dateKey, column) => position.set(dateKey, [weekIndex, column]));
    });

    // 画面に無い日まで展開しても捨てるだけなので、表示範囲で頭打ちにする
    // （日付が壊れていても、ここで必ず止まる）。
    const firstDay = weeks[0][0];
    const lastDay = weeks[weeks.length - 1][6];

    type RawSegment = Omit<WeekSegment, "lane">;
    const rawByWeek: RawSegment[][] = weeks.map(() => []);

    const push = (
      startKey: string,
      endKey: string,
      item: CalendarItem,
      taskField?: TaskDateField,
    ) => {
      if (endKey < firstDay || startKey > lastDay) return;

      const clippedStart = startKey < firstDay ? firstDay : startKey;
      const clippedEnd = endKey > lastDay ? lastDay : endKey;
      if (clippedStart > clippedEnd) return;

      const from = position.get(clippedStart);
      const to = position.get(clippedEnd);
      if (!from || !to) return;

      const [startWeek, startColumn] = from;
      const [endWeek, endColumn] = to;

      for (let weekIndex = startWeek; weekIndex <= endWeek; weekIndex += 1) {
        const column = weekIndex === startWeek ? startColumn : 0;
        const last = weekIndex === endWeek ? endColumn : 6;

        rawByWeek[weekIndex].push({
          item,
          taskField,
          column,
          span: last - column + 1,
          continuesBefore: weekIndex > startWeek || startKey < clippedStart,
          continuesAfter: weekIndex < endWeek || endKey > clippedEnd,
        });
      }
    };

    for (const event of events) {
      const startKey = utils.itemDateKey(event.start);
      const endKey = utils.itemDateKey(event.end);
      push(startKey, endKey < startKey ? startKey : endKey, event);
    }

    // 期限と予定日はそれぞれ別の枠として置く。同じタスクでも意味が違うため、
    // 片方に寄せず、それぞれの日で描き分ける（docs/spec.md §5）。ただし月表示のマスは
    // 日までしか分かれない。同じ日に落ちる枠は、時刻が違っても期限の1つにまとめる。
    for (const task of tasks) {
      for (const occurrence of taskOccurrences(task, utils.itemDateKey, todayKey)) {
        const dateKey = taskOccurrenceCalendarDate(occurrence, utils.itemDateKey, todayKey);
        push(dateKey, dateKey, task, occurrence.field);
      }
    }

    for (const reminder of reminders) {
      const dateKey = utils.itemDateKey(reminder.date);
      push(dateKey, dateKey, reminder);
    }

    // 移動は日をまたぐこともある（夜行バス・飛行機）。予定と同じく、かかる日すべてに置く。
    for (const travel of travels) {
      const startKey = utils.itemDateKey(travel.start);
      const endKey = utils.itemDateKey(travel.end);
      push(startKey, endKey < startKey ? startKey : endKey, travel);
    }

    // 祝日カレンダーの予定を最優先で上の段へ置く（issue #699）。lane割り当ては早い者勝ちの
    // for ループ（下記）のため、ここでの並び順だけで祝日を常に lane 0（最上部）にできる。
    const isHoliday = (segment: RawSegment): boolean =>
      segment.item.kind === "event" && holidayCalendarIds.has(segment.item.calendarId);

    return rawByWeek.map((raw) => {
      raw.sort((a, b) => {
        const holidayDiff = Number(isHoliday(b)) - Number(isHoliday(a));
        if (holidayDiff !== 0) return holidayDiff;
        // 帯（日をまたぐ・終日）を先に置く。後から来た1日ぶんの予定が、
        // 帯の空いている段へ潜り込んで帯を分断しないようにするため。
        const barDiff = Number(isBar(b)) - Number(isBar(a));
        if (barDiff !== 0) return barDiff;
        if (a.column !== b.column) return a.column - b.column;
        if (a.span !== b.span) return b.span - a.span;
        return utils.compareItems(a, b);
      });

      // 段ごとに、どの列が埋まっているかを持つ。帯は span ぶん連続して空いている段に入れる。
      const occupied: boolean[][] = [];
      const segments: WeekSegment[] = [];
      const hiddenByColumn = new Array(7).fill(0);

      for (const raw_ of raw) {
        let lane = 0;

        for (;;) {
          if (!occupied[lane]) occupied[lane] = new Array(7).fill(false);
          const row = occupied[lane];

          let free = true;
          for (let column = raw_.column; column < raw_.column + raw_.span; column += 1) {
            if (row[column]) {
              free = false;
              break;
            }
          }

          if (free) {
            for (let column = raw_.column; column < raw_.column + raw_.span; column += 1) {
              row[column] = true;
            }
            break;
          }

          lane += 1;
        }

        if (lane < lanes) {
          segments.push({ ...raw_, lane });
        } else {
          for (let column = raw_.column; column < raw_.column + raw_.span; column += 1) {
            hiddenByColumn[column] += 1;
          }
        }
      }

      return { segments, hiddenByColumn };
    });
  }, [events, tasks, reminders, travels, utils, weeks, weekHeight, holidayCalendarIds, todayKey]);

  /** その高さにある週の先頭日。余白の中でも、窓の外の週として答える。 */
  const weekKeyAt = useCallback(
    (top: number) => {
      const index = clampWeekIndex(Math.floor(top / weekHeight), geometry.totalWeeks);
      return toDateKey(addDays(parseDateKey(geometry.originWeekKey), index * 7));
    },
    [geometry, weekHeight],
  );

  const rememberAnchor = useCallback(
    (container: HTMLDivElement) => {
      const absIndex = clampWeekIndex(
        Math.floor(container.scrollTop / weekHeight),
        geometry.totalWeeks,
      );
      const weekKey = toDateKey(addDays(parseDateKey(geometry.originWeekKey), absIndex * 7));

      anchorRef.current = {
        weekKey,
        absIndex,
        offset: container.scrollTop - absIndex * weekHeight,
      };

      // 表示形式を切り替えたときの移動先には画面中央にある週を使う。上端の週だと、
      // 半分だけ見えている週を移動先に選ぶことになり、いま読んでいた内容とずれるため。
      const centerWeekKey = weekKeyAt(container.scrollTop + container.clientHeight / 2);
      if (centerWeekKey !== visibleWeekRef.current) {
        visibleWeekRef.current = centerWeekKey;
        notifyRef.current.onVisibleWeekChange(centerWeekKey);
      }
    },
    [geometry, weekHeight, weekKeyAt],
  );

  /** いま見ている月。画面の上から1/3の位置にある週の、中日（4日目）の月を採る。 */
  const monthAtScroll = useCallback(
    (container: HTMLDivElement) => {
      const weekKey = weekKeyAt(container.scrollTop + container.clientHeight / 3);
      return toDateKey(addDays(parseDateKey(weekKey), 3)).slice(0, 7);
    },
    [weekKeyAt],
  );

  useIsomorphicLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    // 月・日を指定した移動（今日・前へ・次へ・日表示からの切り替え）は、位置の維持より優先する。
    if (scrollTarget.nonce !== appliedTargetRef.current) {
      const { day, month } = scrollTarget;
      const target = day
        ? weeks.findIndex((week) => week.includes(day))
        : weeks.findIndex((week) => weekMonthKey(week) === month);

      if (target >= 0) {
        appliedTargetRef.current = scrollTarget.nonce;

        // day を指定した移動（今日・日表示からの切り替え）は、その週を画面中央へ置く。
        // 上端に揃えるだけだと、指定した日が画面の外や端に埋もれて見えることがあるため。
        // month だけの指定（前へ・次へ）は、従来どおりその月の先頭週を上端に揃える。
        container.scrollTop = day
          ? (geometry.lead + target) * weekHeight - (container.clientHeight - weekHeight) / 2
          : (geometry.lead + target) * weekHeight;
        // 水和の直後に週の高さが端末の保存値へ切り替わったとき、同じ基準で位置を保たせる
        // （issue #642）。中央へ置いた週は中央を、上端にそろえた週は上端を軸に換算する。
        resizeAxisRef.current = day ? 0.5 : 0;
        rememberAnchor(container);
        return;
      }
    }

    // 覚えておいた週の通し位置が動いていれば、その差だけ戻す。窓を張り直しただけなら
    // 余白が同じぶん減る（増える）ので差は0になり、ここでは何もしない。
    const anchor = anchorRef.current;
    if (!anchor) return;

    const absIndex = weeksBetween(geometry.originWeekKey, anchor.weekKey);
    if (absIndex === anchor.absIndex) return;

    container.scrollTop += (absIndex - anchor.absIndex) * weekHeight;
    anchorRef.current = { ...anchor, absIndex };
  }, [geometry, weeks, scrollTarget, rememberAnchor, weekHeight]);

  const handleScroll = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;

    rememberAnchor(container);

    const month = monthAtScroll(container);

    if (month !== visibleMonthRef.current) {
      visibleMonthRef.current = month;
      notifyRef.current.onVisibleMonthChange(month);
    }
  }, [monthAtScroll, rememberAnchor, scrollRef]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 曜日の見出しはスクロール領域の外にある。パソコンのスクロールバーは場所を取るため、
          同じ幅を右へ空けないと下の日付セルと列の境目がずれる（issue #136）。 */}
      <div
        className="grid shrink-0 grid-cols-7 border-b border-outline-variant"
        style={{ paddingRight: scrollbarGutter }}
      >
        {Array.from({ length: 7 }, (_, index) => {
          const weekday = (weekStartsOn + index) % 7;

          return (
            <div
              key={weekday}
              className={cn(
                "type-label-small py-1.5 text-center",
                weekdayOnlyTone(weekday) ?? "text-on-surface-variant",
              )}
            >
              {WEEKDAY_LABELS[weekday]}
            </div>
          );
        })}
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        // ブラウザのネイティブ scroll anchoring は無効にし、窓を張り直したときの位置合わせを
        // 上の useIsomorphicLayoutEffect だけに任せる。両方が動くと、どちらの結果が残るかが
        // ブラウザ任せになり、ずれたときに原因を追えないため。
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
      >
        {geometry.lead > 0 && (
          <div aria-hidden style={{ ...voidStyle(weekHeight), height: geometry.lead * weekHeight }} />
        )}

        {weeks.map((week, weekIndex) => {
          const { segments, hiddenByColumn } = layoutByWeek[weekIndex];
          // 未取得の月をただの空白で描くと「予定が無い」と読めてしまう。
          const pending = pendingMonths.has(weekMonthKey(week));

          return (
            <div
              key={week[0]}
              className="relative grid grid-cols-7 border-b border-outline-variant"
              style={{ height: weekHeight }}
            >
              {week.map((dateKey) => {
                const isFirstOfMonth = dateKey.slice(8, 10) === "01";
                const workRecord = workByDate.get(dateKey);

                return (
                  <div
                    key={dateKey}
                    className="relative flex min-w-0 flex-col border-r border-outline-variant p-0.5 last:border-r-0 sm:p-1"
                  >
                    {/*
                      日付の数字だけでなく、日のどこを押しても移動できるようにする。
                      予定の帯はこのセルの上に重ねて描いているため、帯を押したときに
                      こちらへ抜けることはない。
                    */}
                    <button
                      type="button"
                      aria-label={`${Number(dateKey.slice(5, 7))}月${Number(dateKey.slice(8, 10))}日の1日表示へ移動`}
                      className="absolute inset-0 cursor-default select-none"
                      {...dayPress(dateKey)}
                    />

                    {/*
                      日付の数字と、その日の勤務場所。勤務場所は帯の段を使わず、数字の右の
                      空いている幅へ置く（docs/spec.md §34）。幅が足りない列では名前が入る
                      ぶんだけ（文字の途中では切らずに）残り、1文字も入らなければ色だけに
                      なる。狭い列（31px未満）では文字を8pxへ落とし、出張の印は落とす
                      （issue #433）。画面幅では切り替えない（列の幅は表示形式と画面幅の掛け算で決まる
                      ため、ブレークポイントで切ると幅のある列でも名前が消える）。

                      この行はセル幅いっぱいに広がるため、押下は受けない。受けてしまうと、数字の
                      右の空いているところを押したときに上の「1日表示へ移動」まで届かなくなる。
                    */}
                    <div className="pointer-events-none relative flex min-w-0 items-center gap-0.5">
                      {/* 重ねた面より後ろに沈まないよう、数字の側も配置対象にしておく。 */}
                      <button
                        type="button"
                        className={cn(
                          "pointer-events-auto relative grid h-7 min-w-7 shrink-0 place-items-center self-start rounded-full text-[11px] select-none sm:h-6 sm:min-w-6 sm:px-1.5 sm:text-xs",
                          // 1日は `9/1` のように中身で広がる。左右の余白まで同じにすると、
                          // その日だけ勤務場所へ残る幅が1文字ぶんを割り、名前が消える。
                          // `min-w-7` があるため、詰めても押せる大きさは変わらない。
                          isFirstOfMonth ? "px-1" : "px-2",
                          dateKey === todayKey
                            ? "bg-primary font-semibold text-primary-foreground"
                            : // マスの中に曜日は出ないため、休みの日かどうかは数字の色でしか
                              // 分からない（issue #413）。今日は紫の丸のままにする。
                              cn("font-medium hover:bg-muted", dayTone(dateKey)),
                        )}
                        {...dayPress(dateKey)}
                      >
                        {/* 月替わりは日付の並びだけでは分からないため、1日にだけ月を添える。 */}
                        {isFirstOfMonth
                          ? `${Number(dateKey.slice(5, 7))}/1`
                          : Number(dateKey.slice(8, 10))}
                      </button>

                      {/*
                        名前をどこまで出すかは、数字の右に残っている幅そのもので決まる
                        （画面幅では切り替えない）。その幅をチップから読めるよう、
                        残りを占めるこの枠をコンテナにする。
                      */}
                      {workRecord && (
                        <div className="@container flex min-w-0 flex-1">
                          <WorkPlaceChip record={workRecord} options={workPlaceOptions} />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {/*
                帯は日のセルの中ではなく、週全体に重ねた格子へ置く。セルの中に置くと
                日をまたぐ予定を1本につなげられず、日ごとに切れて見えるため。
              */}
              <div className="pointer-events-none absolute inset-x-0 top-8 bottom-0.5 grid auto-rows-[18px] grid-cols-7 overflow-hidden sm:bottom-1 sm:auto-rows-[19px]">
                {(() => {
                  const lanes = lanesForHeight(weekHeight);
                  return (
                    <>
                      {pending
                        ? PENDING_BARS.map((bar, index) => (
                            <div
                              key={index}
                              className="mx-0.5 h-4 animate-pulse rounded-item bg-on-surface/8 sm:mx-1"
                              style={{ gridColumn: `${bar.column} / span ${bar.span}`, gridRow: bar.lane }}
                            />
                          ))
                        : segments.map((segment) => (
                            <div
                              // 期限と予定日が同じ列に並ぶこともあるため、どちらの枠かまで含めて区別する。
                              key={`${segment.item.id}-${segment.taskField ?? ""}-${segment.column}`}
                              className={cn(
                                "pointer-events-auto min-w-0",
                                // 週をまたぐ側は余白を詰め、隣の週の端と地続きに見えるようにする。
                                segment.continuesBefore ? "pl-0" : "pl-0.5 sm:pl-1",
                                segment.continuesAfter ? "pr-0" : "pr-0.5 sm:pr-1",
                              )}
                              style={{
                                gridColumn: `${segment.column + 1} / span ${segment.span}`,
                                gridRow: segment.lane + 1,
                              }}
                            >
                              {renderChip(
                                segment,
                                utils,
                                todayKey,
                                onOpenEvent,
                                onOpenTask,
                                onOpenReminder,
                                onOpenTravel,
                              )}
                            </div>
                          ))}

                      {!pending &&
                        hiddenByColumn.map((hidden, column) =>
                          hidden > 0 ? (
                            <button
                              key={week[column]}
                              type="button"
                              onClick={() => onSelectDay(week[column])}
                              className="pointer-events-auto truncate px-0.5 text-left text-[10px] whitespace-nowrap text-on-surface-variant sm:px-1 sm:hover:text-foreground"
                              style={{ gridColumn: column + 1, gridRow: lanes + 1 }}
                            >
                              <span className="sm:hidden">+{hidden}</span>
                              <span className="hidden sm:inline">ほか {hidden}件</span>
                            </button>
                          ) : null,
                        )}
                    </>
                  );
                })()}
              </div>
            </div>
          );
        })}

        {trail > 0 && (
          <div aria-hidden style={{ ...voidStyle(weekHeight), height: trail * weekHeight }} />
        )}
      </div>
    </div>
  );
}

function renderChip(
  segment: WeekSegment,
  utils: CalendarDateUtils,
  todayKey: string,
  onOpenEvent: (event: CalendarEventItem) => void,
  onOpenTask: (task: TaskItem) => void,
  onOpenReminder: (reminder: ReminderItem) => void,
  onOpenTravel: (travel: TravelItem) => void,
) {
  const item = segment.item;

  if (item.kind === "event") {
    return (
      <EventChip
        event={item}
        utils={utils}
        continuesBefore={segment.continuesBefore}
        continuesAfter={segment.continuesAfter}
        onOpen={() => onOpenEvent(item)}
      />
    );
  }

  if (item.kind === "reminder") {
    return <ReminderChip reminder={item} utils={utils} onOpen={() => onOpenReminder(item)} />;
  }

  if (item.kind === "travel") {
    return (
      <TravelChip
        travel={item}
        utils={utils}
        continuesBefore={segment.continuesBefore}
        onOpen={() => onOpenTravel(item)}
      />
    );
  }

  return (
    <TaskChip
      task={item}
      field={segment.taskField ?? "due"}
      utils={utils}
      todayKey={todayKey}
      onOpen={() => onOpenTask(item)}
    />
  );
}

/**
 * 日付リマインドは完了して消化するタスクとは別物。塗りつぶさず、菱形の印で
 * 予定・タスクと描き分ける（docs/spec.md §9）。
 *
 * 年目のラベルは項目名と同じ1つの文字列として流す。別の要素に分けて縮まないようにすると、
 * 枠が狭いときに名前のほうが削られ、年目だけが残って何の項目か読めなくなるため（issue #171）。
 */
function ReminderChip({
  reminder,
  utils,
  onOpen,
}: {
  reminder: ReminderItem;
  utils: CalendarDateUtils;
  onOpen: () => void;
}) {
  const yearLabel = reminderAnnualYearShortLabel(reminder);
  const fullYearLabel = reminderAnnualYearLabel(reminder);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="type-label-small flex h-[17px] w-full min-w-0 items-center gap-1 overflow-hidden rounded-item border border-tertiary/60 bg-surface-container-lowest px-1 text-left text-[9px] leading-[15px] font-medium sm:h-[18px] sm:text-[10px] sm:leading-4"
      title={fullYearLabel ? `${reminder.title} ${fullYearLabel}` : reminder.title}
    >
      <ReminderMark source={reminder.source} />
      {reminder.hasTime && (
        <span className="hidden shrink-0 opacity-70 sm:inline">{utils.formatTime(reminder.date)}</span>
      )}
      <span className="clip-nowrap">
        {reminder.title}
        {yearLabel && <span className="opacity-70"> {yearLabel}</span>}
      </span>
    </button>
  );
}

/**
 * 予定は占有した時間の「幅」。カレンダー色の面と枠で表す（issue #573）。
 *
 * 以前はカレンダー色でベタ塗りしていたが、予定が3件並ぶとマスの大半が飽和した色になり、
 * 日付の数字・勤務場所のチップが予定の色に負けていた。色は左の3pxへ集約する。
 */
function EventChip({
  event,
  utils,
  continuesBefore,
  continuesAfter,
  onOpen,
}: {
  event: CalendarEventItem;
  utils: CalendarDateUtils;
  continuesBefore: boolean;
  continuesAfter: boolean;
  onOpen: () => void;
}) {
  const colors = tintedEventColors(event.color);
  // 中止・不参加の記録（docs/spec.md §37）。古い応答には項目自体が無いため null で受ける。
  const outcome = event.outcome ?? null;
  // 仮の予定・中止/不参加の両方が付いていることもあるため、まとめて添える（issue #688）。
  const statusPrefix = [event.tentative && "仮", outcome && EVENT_OUTCOME_KIND_LABELS[outcome.kind]]
    .filter(Boolean)
    .join("、");

  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "type-label-small flex h-[17px] w-full min-w-0 items-center gap-1 overflow-hidden rounded-item border px-1 text-left text-[9px] leading-[15px] font-medium sm:h-[18px] sm:text-[10px] sm:leading-4",
        // 起こらなかった予定も塗りは落とさない（docs/spec.md §37）。以前は opacity を55%まで
        // 下げていたが、面が淡くなった以上（issue #573）そこへ掛けると面も文字も消える。
        // 「起こらなかった」は文字色・打ち消し線・印の3つで示し、面はそのままにする。塗りを
        // 抜くと、終日エリアで活動記録（面を外して枠と印だけ）と同じ描き分けになるため。
        // 文字色は三項で選ぶ（Tailwindは同じ役割のユーティリティをクラス名の並び順では
        // 解決しないため、両方を並べるとどちらが勝つか決まらない）。
        outcome ? "text-on-surface-variant" : "text-on-surface",
        // 週をまたぐ側は角を落とし、境界の線も引かない。切れずに続いていることを示す。
        continuesBefore && "rounded-l-none border-l-0",
        continuesAfter && "rounded-r-none border-r-0",
        // 仮の予定（issue #688）は枠線を破線にする（タスクの予定日枠と同じ表現）。
        event.tentative && "border-dashed",
      )}
      style={{
        backgroundColor: colors.background,
        borderColor: colors.border,
      }}
      title={statusPrefix ? `${statusPrefix}: ${event.title}` : event.title}
    >
      {/* 印は名前の直前。狭い列では時刻（sm:inline）の側が先に落ちる。 */}
      {outcome && !continuesBefore && <EventOutcomeMark className="size-[9px] sm:size-2.5" />}
      {/* 開始時刻は実際に始まる日にだけ添える。続きの側に出すと、その日に始まったように読めるため。 */}
      {!event.allDay && !continuesBefore && (
        <span className="hidden shrink-0 opacity-75 sm:inline">
          {utils.formatTime(event.start)}
        </span>
      )}
      {/*
        週の境界で切れた続きの側にもタイトルを出す。その週だけを見ている人には
        前の週の帯が見えず、名前の無い帯だけが残ってしまうため。

        打ち消し線は名前にだけ引く。時刻まで引くと枠の中の全部に線が乗り、何が書いてあるか
        読みにくくなる。消えたのは「その予定が行われたこと」なので、線は名前に乗せる。
      */}
      <span className={cn("clip-nowrap", outcome && "line-through")}>{event.title}</span>
      {/* 色と線だけに意味を持たせない。中止か不参加かは読み上げにも残す。 */}
      {event.tentative && <span className="sr-only">（仮の予定）</span>}
      {outcome && <span className="sr-only">（{EVENT_OUTCOME_KIND_LABELS[outcome.kind]}）</span>}
    </button>
  );
}

/**
 * タスクは塗らず、先頭のチェックボックスで予定と描き分ける（docs/spec.md §5・issue #573）。
 *
 * 予定日の枠は、同じ形のまま枠線を破線・印の輪郭を薄くして描く。締切ではなく見込みであることを
 * 一目で分けるためで、別の形にしないのは同じタスクの枠だと分かるようにするため。
 */
function TaskChip({
  task,
  field,
  utils,
  todayKey,
  onOpen,
}: {
  task: TaskItem;
  field: TaskDateField;
  utils: CalendarDateUtils;
  todayKey: string;
  onOpen: () => void;
}) {
  const planned = field === "planned";
  const date = planned ? task.planned : task.due;
  const hasTime = planned ? task.plannedHasTime : task.hasTime;
  // 紐づけの印は枠と行き先を突き合わせて出す。期限と予定日は別々の予定へ紐づけられる
  // （docs/spec.md §31）。月表示のマスは日までしか分かれず、同じ日の期限と予定日は期限の
  // 1枠にまとまる（issue #338）。まとまった枠は両方の日付を表しているため、印も両方出す。
  // 片方を落とすと、その紐づけの段階もずれも月表示のどこにも出なくなる。
  // 紐づいたタスクは段階の印に置き換わり、チェックボックスは並べない（docs/spec.md §38）。
  // 段階の印はすでに線画で、「2pxの縦棒が印として読まれない」という issue #573 の問題には
  // 当たらない。2つ並べると項目名から11pxほど奪う（狭いときは印より名前・issue #433）。
  const links = taskFieldsInFrame(task, field, utils.itemDateKey, todayKey)
    .map((each) => taskLinkForField(task, each))
    .filter((item): item is TaskEventLinkItem => item !== null);

  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "type-label-small flex h-[17px] w-full min-w-0 items-center gap-1 overflow-hidden rounded-item border border-outline bg-surface-container-lowest px-1 text-left text-[9px] leading-[15px] font-medium sm:h-[18px] sm:text-[10px] sm:leading-4",
        planned && "border-dashed",
        task.done && "text-on-surface-variant line-through",
      )}
      title={
        links.length > 0
          ? `${links.map(taskLinkTargetedLabel).join("、")}: ${task.title}`
          : planned
            ? `予定日: ${task.title}`
            : task.title
      }
    >
      {links.length > 0 ? (
        links.map((link) => (
          <TaskStageMark
            key={link.id}
            stage={link.stage}
            drifted={link.drifted}
            className="h-2 w-2.5"
          />
        ))
      ) : (
        <TaskCheckMark done={task.done} planned={planned} size="sm" />
      )}
      {hasTime && date && (
        <span className="hidden shrink-0 opacity-70 sm:inline">{utils.formatTime(date)}</span>
      )}
      <span className="clip-nowrap">{task.title}</span>
    </button>
  );
}

/**
 * 移動は予定とまったく同じ塗り・枠にし、交通手段の印と行き先だけを出す（docs/spec.md §29）。
 *
 * 以前は月表示だけ塗らず輪郭だけにしていた。移動は予定に1件ずつ付くため、ベタ塗りの帯にすると
 * その日に何があるかを読む前にマスが埋まる、という理由だった。予定の塗りが地の色近くまで落ちた
 * いま（issue #573）、その理由は当てはまらない。同じ「移動」カレンダーへ保存されているのに
 * 月表示と時間グリッド（`TravelBlock`）で塗り方が違う状態のほうが読み違えを生むため揃える。
 * 移動だと分かるのは交通手段の印だけになる（時間グリッドと同じ・issue #502）。
 *
 * 出発地を出さないのは従来どおり。「どこへ向かうか」が分かれば予定と結び付けられる。
 *
 * 印は交通手段ごとの線画にする（issue #548）。チップに出るのは行き先と出発時刻だけで、車で行くのか
 * 電車で行くのかは押して開くまで読めなかった。色だけに意味を持たせないのと同じ理由で、印だけが
 * 示すことになる交通手段は `title` にも添える。印の色は `text-travel` のまま残す。移動の帯は
 * 淡い面しか持たず、下地は常に画面の背景になるため、専用色でも背景に沈まない。
 */
function TravelChip({
  travel,
  utils,
  continuesBefore,
  onOpen,
}: {
  travel: TravelItem;
  utils: CalendarDateUtils;
  continuesBefore: boolean;
  onOpen: () => void;
}) {
  const colors = tintedEventColors(travel.color);

  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "type-label-small flex h-[17px] w-full min-w-0 items-center gap-1 overflow-hidden rounded-item border px-1 text-left text-[9px] leading-[15px] font-medium text-on-surface sm:h-[18px] sm:text-[10px] sm:leading-4",
        // 日をまたいだ続きの側は角を落とし、境界の線も引かない（予定と同じ扱い）。
        continuesBefore && "rounded-l-none border-l-0",
      )}
      style={{
        backgroundColor: colors.background,
        borderColor: colors.border,
      }}
      title={`${travel.title}（${TRAVEL_MODE_LABELS[travel.mode]} ${utils.formatTime(travel.start)}発）`}
    >
      <TravelMark mode={travel.mode} className="size-2.5 text-travel" />
      {/* 出発時刻は実際に出発する日にだけ添える。日をまたいだ続きの側に出すと、その日に出発したように読める。 */}
      {!continuesBefore && (
        <span className="hidden shrink-0 opacity-70 sm:inline">{utils.formatTime(travel.start)}</span>
      )}
      <span className="clip-nowrap">{placeDisplayName(travel.destination)}</span>
    </button>
  );
}
