"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { TimeField } from "@/components/calendar/date-time-picker";
import {
  applyOverride,
  checkDays,
  checkForm,
  commutes,
  dayEditsFromOverride,
  modeChange,
  modeUsesTrain,
  routesFor,
  defaultForm,
  describePlan,
  type DayEdits,
  rebase,
  keyCandidates,
  missingTrainLegs,
  resolveKey,
  trainMissing,
  trainsFor,
  trainWarnings,
  withDefaultTrains,
  toTime,
  type Leg,
  type SyncConfig,
  type SyncContext,
  type SyncField,
  type SyncForm,
} from "@/lib/work-sync/form";
import { enumerateDates, type WorkRecordOverride } from "@/lib/work-sync/plan";
import { TRAVEL_MODES, TRAVEL_MODE_LABELS } from "@/types/calendar";

const FIELD_LABELS: Record<SyncField, string> = {
  workEnabled: "勤務予定の反映",
  start: "勤務開始",
  end: "勤務終了",
  outEnabled: "往路の反映",
  outMinutes: "往路の所要時間",
  backEnabled: "復路の反映",
  backMinutes: "復路の所要時間",
  outMode: "往路の移動方法",
  backMode: "復路の移動方法",
  outTrainId: "往路の電車",
  backTrainId: "復路の電車",
};

/**
 * 勤務入力ダイアログの「カレンダーへの反映」欄（issue #1099・docs/spec.md §46）。
 *
 * 勤務先（出張は行き先）に応じて、設定の既定値を初期表示する。ここで変えた値はその勤務記録の値
 * として保存し、設定の既定は更新しない。設定が無くても、この欄だけで入力して保存できる。
 * 勤務先を変えたときは新しい既定を出しつつ、手で変えた項目は残してその旨を知らせる。
 */
export function useWorkSyncFields({
  recordId,
  original = null,
  text,
  isTrip,
  annualLeave,
  fullDayOff,
  startDate,
  endDate,
  segmented = false,
}: {
  recordId: string | null;
  /**
   * 既存の記録の元の勤務先（issue #1834）。入力が元の記録から勤務先・出張か・全休を外れたかを、
   * ダイアログの初期入力ではなくこれと比べて決める（全休の記録は勤務場所が無く、ダイアログは
   * 先頭の選択肢を入れて開くため）。新規の記録は null。
   */
  original?: { text: string; isTrip: boolean; fullDayOff: boolean } | null;
  /** 勤務場所、または出張の行き先の入力。 */
  text: string;
  isTrip: boolean;
  annualLeave: string | null;
  /** 全休・休みなど、勤務しない日。 */
  fullDayOff: boolean;
  startDate: string;
  endDate: string;
  /**
   * 時間帯の内訳を使っているか（issue #1155）。使っている間は勤務の時刻を区切りが決め、
   * 移動は場所が変わるたびに既定の移動時間で作るため、時刻・所要時間の欄を出さず反映の
   * オン・オフだけを選ばせる。
   */
  segmented?: boolean;
}) {
  const [config, setConfig] = useState<SyncConfig | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/work/sync-config${recordId ? `?recordId=${encodeURIComponent(recordId)}` : ""}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: SyncConfig | null) => {
        if (cancelled) return;
        if (data) setConfig(data);
        else setLoadFailed(true);
      })
      .catch(() => !cancelled && setLoadFailed(true));
    return () => {
      cancelled = true;
    };
  }, [recordId]);

  const candidates = config ? keyCandidates(config) : [];
  const key = config ? resolveKey(text, candidates) : text.trim();
  const context: SyncContext = { key, isTrip, annualLeave };
  const contextId = `${key}|${isTrip}|${annualLeave ?? ""}`;
  const placeId = `${key}|${isTrip}`;

  // 既存の記録で、元の記録から勤務先が変わったか（issue #1834）。設定の読み込み後に両方を
  // resolveKey() に通して比べる。元が全休・休みなら、勤務する日へ変えた時点で変わったとする。
  const placeChanged = Boolean(
    config &&
      original &&
      !fullDayOff &&
      (original.fullDayOff ||
        original.isTrip !== isTrip ||
        resolveKey(original.text, candidates) !== key),
  );

  // 新規の記録と、勤務先を変えた既存の記録だけ、デフォルトの電車を最初から選ぶ
  // （開いただけの既存の記録は保存した指定のまま・issue #1371・#1834）。
  const seedForm = (base: SyncForm) =>
    config && (!recordId || placeChanged) ? withDefaultTrains(base, config, context) : base;
  const [previousContextId, setPreviousContextId] = useState(contextId);
  const [previousPlaceId, setPreviousPlaceId] = useState(placeId);
  const [edited, setEdited] = useState<SyncForm | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<SyncField>>(new Set());
  const [kept, setKept] = useState<SyncField[]>([]);

  // 勤務先が変わっていなければ保存した指定（前の勤務先向けの区間の指定は除く）を、
  // 変わっていれば新しい勤務先の既定（デフォルトの電車つき）を出す。
  // 開いた時点の入力（年休区分を含む）は、設定の読み込み後のキーで固定する（読み込み前は
  // resolveKey() を通せず `名前 住所` の行き先で食い違うため）。
  const [openedContextId, setOpenedContextId] = useState<string | null>(null);
  if (config && openedContextId === null) setOpenedContextId(contextId);
  const initialFor = (cfg: SyncConfig) =>
    placeChanged
      ? seedForm(defaultForm(cfg, context))
      : contextId === (openedContextId ?? contextId)
        ? applyOverride(seedForm(defaultForm(cfg, context)), cfg.override, cfg, context)
        : seedForm(defaultForm(cfg, context));

  // 勤務先などが変わったら新しい既定を出す。手で変えた項目は残し、残したことを知らせる
  // （勤務先そのものが変わったときは、所要時間・方法・電車は前の勤務先の値なので残さない）。
  if (contextId !== previousContextId) {
    setPreviousContextId(contextId);
    setPreviousPlaceId(placeId);
    if (config && edited) {
      const result = rebase(edited, touched, initialFor(config), {
        placeChanged: placeId !== previousPlaceId,
      });
      setEdited(result.form);
      setKept(result.kept);
    } else {
      setKept([]);
    }
  }

  const initial = config ? initialFor(config) : null;
  const form = edited ?? initial;

  const change = (patch: Partial<SyncForm>) => {
    if (!form) return;
    setEdited({ ...form, ...patch });
    setTouched(new Set([...touched, ...(Object.keys(patch) as SyncField[])]));
    setKept((current) => current.filter((field) => !(field in patch)));
  };

  // 期間の出張の日ごとの勤務時間（issue #1342）。内訳（時間帯）を使う間は区切りが決める。
  const [dayEdited, setDayEdited] = useState<DayEdits | null>(null);
  const dayEdits = dayEdited ?? dayEditsFromOverride(config?.override ?? null);
  const daysEnabled = isTrip && endDate > startDate && !segmented;
  const changeDay = (date: string, patch: Partial<{ start: string; end: string }>) => {
    if (!form) return;
    const current = dayEdits[date] ?? { start: form.start, end: form.end };
    setDayEdited({ ...dayEdits, [date]: { ...current, ...patch } });
  };

  const reset = () => {
    setDayEdited(null);
    setEdited(null);
    setTouched(new Set());
    setKept([]);
  };

  /** 保存前の検証。送る指定が無ければ payload は undefined（既存の指定・既定のまま）。 */
  const build = (): { payload?: WorkRecordOverride; error?: string } => {
    if (!config || !config.enabled || !form || fullDayOff) return {};
    if (segmented) {
      // 時刻・所要時間は区切りと既定の移動時間が決める。この記録の指定には反映の有無だけを残す。
      return {
        payload: {
          workEnabled: form.workEnabled,
          startMinutes: null,
          endMinutes: null,
          outbound: { enabled: form.outEnabled, minutes: null },
          return: { enabled: form.backEnabled, minutes: null },
        },
      };
    }
    const result = checkForm(form, config, context, { fullDayOff });
    if (!result.ok) return { error: result.message };
    if (!daysEnabled) return { payload: result.payload };
    const days = checkDays(dayEdits, form, { startDate, endDate });
    if (!days.ok) return { error: days.message };
    return {
      payload: Object.keys(days.days).length > 0 ? { ...result.payload, days: days.days } : result.payload,
    };
  };

  const withCommute = config ? commutes(config, context) : false;
  const lines = config && form && !fullDayOff ? describePlan(form, config, context, { startDate, endDate }, daysEnabled ? dayEdits : {}) : [];
  // 電車が見つからない往路・復路（issue #1759）。保存は止めず、反映の欄を開いて知らせる。
  const needsAttention =
    Boolean(config?.enabled && form && !fullDayOff && !segmented) &&
    missingTrainLegs(form!, config!, context).length > 0;
  const warnings =
    config && form && !fullDayOff && !segmented
      ? trainWarnings(form, config, context, { startDate, endDate }, daysEnabled ? dayEdits : {})
      : [];

  const node = (() => {
    if (!config) {
      return loadFailed ? (
        <p className="type-body-small text-on-surface-variant">
          カレンダーへの反映の設定を読み込めませんでした。勤務記録だけを保存します。
        </p>
      ) : null;
    }
    if (!config.enabled) {
      return (
        <p className="type-body-small text-on-surface-variant">
          勤務予定・移動の自動作成はオフです（設定の「勤務」でオンにできます）。
        </p>
      );
    }
    if (fullDayOff) {
      return (
        <p className="type-body-small text-on-surface-variant">
          年休・休みの日は勤務予定・移動を作りません。以前に自動で作った分があれば保存時に削除します。
        </p>
      );
    }
    if (!form) return null;

    const leg = (
      label: string,
      kind: Leg,
      enabledField: "outEnabled" | "backEnabled",
      minutesField: "outMinutes" | "backMinutes",
      trainField: "outTrainId" | "backTrainId",
      modeField: "outMode" | "backMode",
    ) => {
      const trains = trainsFor(config, context, kind);
      const trainId = form[trainField];
      const mode = form[modeField];
      const canTrain = modeUsesTrain(mode);
      const registered = routesFor(config, context, kind);
      const useTrain = trainId !== "" && canTrain;
      const missing = useTrain && trainMissing(config, context, kind, trainId);
      const enabled = form[enabledField];
      return (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <Switch
              aria-label={`${label}をカレンダーへ反映`}
              checked={enabled}
              onCheckedChange={(checked) => change({ [enabledField]: checked })}
            />
            <span className="type-body-medium w-8 shrink-0">{label}</span>
            <div role="group" aria-label={`${label}の移動方法`} className="flex flex-wrap gap-1.5">
              {TRAVEL_MODES.map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  aria-pressed={candidate === mode}
                  disabled={!enabled}
                  className={`type-label-large rounded-md border px-3 py-1.5 disabled:opacity-38 ${candidate === mode ? "border-primary bg-secondary-container" : "border-outline-variant"}`}
                  onClick={() => change(modeChange(config, context, kind, candidate))}
                >
                  {TRAVEL_MODE_LABELS[candidate]}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-3 pl-11">
            {canTrain && <div role="group" aria-label={`${label}の指定方法`} className="inline-flex overflow-hidden rounded-lg border border-outline-variant">
              {(
                [
                  ["duration", "所要時間"],
                  ["train", "電車"],
                ] as const
              ).map(([value, text]) => {
                const selected = (value === "train") === useTrain;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={selected}
                    disabled={!enabled || (value === "train" && trains.length === 0 && !useTrain)}
                    className={`type-label-large px-3 py-1.5 disabled:opacity-38 ${selected ? "bg-secondary-container text-on-secondary-container" : ""}`}
                    onClick={() =>
                      change({ [trainField]: value === "train" ? (trains[0]?.id ?? "") : "" })
                    }
                  >
                    {text}
                  </button>
                );
              })}
            </div>}
            {!useTrain && (
              <Input
                id={`work-sync-${kind}-minutes`}
                label="所要時間（分）"
                variant="flat"
                aria-label={`${label}の所要時間（分）`}
                inputMode="numeric"
                placeholder="分を入力"
                className="min-w-0 flex-1"
                disabled={!enabled}
                value={form[minutesField]}
                onChange={(event) => change({ [minutesField]: event.target.value })}
              />
            )}
          </div>
          {enabled && mode !== "" && !useTrain && !registered.some((row) => row.mode === mode) && (
            <p className="type-body-small pl-11 text-on-surface-variant">
              {TRAVEL_MODE_LABELS[mode]}は未登録です。所要時間を入力するか、勤務画面の「勤務先の登録」で登録してください。
            </p>
          )}
          {useTrain && (
            <div className="flex flex-col gap-2 pl-1">
              <div className="flex flex-wrap gap-2">
                {trains.map((train) => {
                  const selected = train.id === trainId;
                  return (
                    <button
                      key={train.id}
                      type="button"
                      aria-pressed={selected}
                      disabled={!enabled}
                      className={`type-body-small flex min-w-40 flex-1 flex-col rounded-lg border px-3 py-2 text-left disabled:opacity-38 ${selected ? "border-primary bg-secondary-container" : "border-outline-variant"}`}
                      onClick={() => change({ [trainField]: train.id })}
                    >
                      <span className="type-title-small tabular-nums">
                        {toTime(train.departMinutes)} → {toTime((train.departMinutes + train.durationMinutes) % 1440)}
                        {train.isDefault && (
                          <span className="type-label-small ml-2 rounded-sm bg-primary px-2 py-0.5 text-on-primary">
                            デフォルト
                          </span>
                        )}
                      </span>
                      <span className="text-on-surface-variant">
                        {train.label}<span className="ml-3">{train.durationMinutes}分</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {trains.find((train) => train.id === trainId)?.note && (
                <p className="type-body-small whitespace-pre-line rounded-md bg-surface-container py-2 pr-2 pl-4 text-on-surface-variant">
                  {trains.find((train) => train.id === trainId)?.note}
                </p>
              )}
              {missing && (
                <p role="alert" className="type-body-small rounded-md border border-error px-2 py-1.5 text-error">
                  {label}の電車が見つかりません（削除・差し替えされたか、勤務先が変わりました）。このまま保存すると、
                  {label}の移動は今のまま残します。作り直すときは電車を選び直すか、所要時間に切り替えてください。
                </p>
              )}
            </div>
          )}
          {!useTrain && enabled && trains.length === 0 && (
            <p className="type-body-small text-on-surface-variant">
              勤務画面の「勤務先の登録」で電車を登録すると、時刻を指定して作れます。
            </p>
          )}
        </div>
      );
    };

    if (segmented) {
      const toggle = (
        id: string,
        label: string,
        field: "workEnabled" | "outEnabled" | "backEnabled",
      ) => (
        <div key={id} className="flex items-center gap-3">
          <Switch
            aria-label={`${label}をカレンダーへ反映`}
            checked={form[field]}
            onCheckedChange={(checked) => change({ [field]: checked })}
          />
          <span className="type-body-medium">{label}</span>
        </div>
      );
      return (
        <div className="flex flex-col gap-3">
          {toggle("work", "勤務予定", "workEnabled")}
          {toggle("out", "往路（自宅から・場所の移動）", "outEnabled")}
          {toggle("back", "復路（自宅へ）", "backEnabled")}
          <p className="type-body-small text-on-surface-variant">
            時間帯を分けている間は、区切りごとに勤務予定を作り、場所が変わるたびに移動を作ります。
            時刻は区切りから決まり、所要時間は「勤務先の登録」の既定の移動時間を使います。
            電車の時刻を指定するには、時間帯の内訳を使わない記録にしてください。
          </p>
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <Switch
            aria-label="勤務予定をカレンダーへ反映"
            checked={form.workEnabled}
            onCheckedChange={(checked) => change({ workEnabled: checked })}
          />
          <span className="type-body-medium">勤務予定</span>
        </div>
        {/* 時刻は押すと下にホイールが開く（端末ネイティブの時刻欄は使わない・issue #1771）。 */}
        <div className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="w-20 shrink-0 text-on-surface-variant">勤務時間</span>
          <TimeField
            id="work-sync-start"
            label="勤務開始"
            value={form.start}
            onChange={(next) => change({ start: next })}
          />
          <span className="text-on-surface-variant">〜</span>
          <TimeField
            id="work-sync-end"
            label="勤務終了"
            value={form.end}
            defaultTime={form.start || "18:00"}
            onChange={(next) => change({ end: next })}
          />
        </div>
        {daysEnabled && (
          <div className="flex flex-col gap-2">
            <p className="type-label-medium text-on-surface-variant">日ごとの勤務時間（変える日だけ直す）</p>
            {enumerateDates(startDate, endDate).map((date, index, all) => {
              const value = dayEdits[date] ?? { start: form.start, end: form.end };
              const role = index === 0 ? "初日" : index === all.length - 1 ? "最終日" : "途中";
              return (
                <div key={date} className="flex flex-wrap items-center gap-x-2 text-sm">
                  <span className="w-20 shrink-0 text-on-surface-variant">
                    {Number(date.slice(5, 7))}/{Number(date.slice(8, 10))} {role}
                  </span>
                  <TimeField
                    label={`${date}の勤務開始`}
                    value={value.start}
                    onChange={(next) => changeDay(date, { start: next })}
                  />
                  <span className="text-on-surface-variant">〜</span>
                  <TimeField
                    label={`${date}の勤務終了`}
                    value={value.end}
                    defaultTime={value.start || "18:00"}
                    onChange={(next) => changeDay(date, { end: next })}
                  />
                </div>
              );
            })}
          </div>
        )}
        {withCommute && (
          <div className="flex flex-col gap-2">
            {leg("往路", "out", "outEnabled", "outMinutes", "outTrainId", "outMode")}
            {leg("復路", "back", "backEnabled", "backMinutes", "backTrainId", "backMode")}
            {warnings.map((warning) => (
              <p key={warning} role="alert" className="type-body-small text-error">
                {warning}
              </p>
            ))}
            <p className="type-body-small text-on-surface-variant">
              所要時間は、往路が勤務開始に着く時刻、復路が勤務終了に出発する時刻で作ります。電車は選んだ電車の時刻で作ります。
              {isTrip && "出張は初日に往路、最終日に復路です。"}
            </p>
          </div>
        )}
        <div className="type-body-small rounded-lg bg-surface-container px-3 py-2">
          {lines.length > 0 ? (
            <>
              <p className="text-on-surface-variant">保存すると次を反映します</p>
              <ul>
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-on-surface-variant">
              カレンダーへは反映せず、勤務記録だけを保存します（自動作成済みの分があれば削除します）。
            </p>
          )}
        </div>
        {kept.length > 0 && (
          <div className="type-body-small flex flex-col gap-1 text-on-surface-variant">
            <p>
              勤務先に合わせた既定を表示しています。変更済みの{" "}
              {kept.map((field) => FIELD_LABELS[field]).join("、")} は変えていません。
            </p>
            <Button type="button" variant="ghost" size="sm" className="self-start" onClick={reset}>
              すべて既定に戻す
            </Button>
          </div>
        )}
        <p className="type-body-small text-on-surface-variant">
          ここでの変更はこの記録だけの値で、設定の既定値は変わりません。
        </p>
      </div>
    );
  })();

  /** 時間帯を分け始めるときの初期の区切り（午前・午後）に使う、設定の勤務時間と昼休み。 */
  const window = config
    ? {
        start: config.startMinutes,
        end: config.endMinutes,
        lunchStart: config.lunchStartMinutes,
        lunchEnd: config.lunchEndMinutes,
      }
    : null;

  return { node, build, window, needsAttention };
}
