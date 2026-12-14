/**
 * 「今の活動」の推測（issue #1983・docs/spec.md §27）。DB・外部APIには触れない純粋な計算。
 *
 * 予定・移動・勤務の自動生成予定から、いまやっていそうな記録の項目を規則で1つだけ選ぶ。
 * AIは使わない（呼ぶたびに利用枠を消費し、毎分の判定には向かないため）。
 *
 * 口を出すのは「何も記録していない」か「記録中の移動の到着予定を過ぎた」ときだけにする。
 * 家事・睡眠など、利用者が自分で選んで記録している最中に別の項目を勧めると邪魔になるため。
 */

/** 移動の記録とみなす項目名（`classifyActivityKind` と同じ）。 */
export const TRAVEL_ACTIVITY_TITLE = "移動";
/** 勤務の自動生成予定に当てる項目名。 */
export const WORK_ACTIVITY_TITLE = "仕事";

/** 到着予定から通知を送るまでの待ち。到着直後は歩いている最中のことが多い。 */
export const GUESS_NOTIFY_DELAY_MINUTES = 10;

/** 到着がこれより前なら、予定の開始を根拠の時刻にする（早く着いて待っていた分まで記録しない）。 */
const ARRIVAL_LEAD_MINUTES = 30;

/**
 * 到着予定から、通知の送信予定がいちばん遅くなるまでの長さ。到着の10分後の30分後までに始まる
 * 予定を、開始の10分後に知らせる。下書きの作り直しは、この範囲の移動を読み直す必要がある。
 */
export const GUESS_NOTIFY_MAX_AFTER_ARRIVAL_MINUTES =
  GUESS_NOTIFY_DELAY_MINUTES * 2 + ARRIVAL_LEAD_MINUTES;

/** 項目名を予定名の一部として照合するときの最短の長さ。1文字だと無関係な予定にも当たる。 */
const MIN_PARTIAL_MATCH_LENGTH = 2;

export type GuessPreset = { id: string; name: string };

export type GuessTravel = {
  id: string;
  origin: string;
  destination: string;
  departAt: string;
  arriveAt: string;
};

/** 時刻のある予定（終日・活動記録の保存先・書き出した移動は呼び出し側で除く）。 */
export type GuessEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  /** 勤務記録から自動生成した勤務予定か（→「仕事」）。 */
  workGenerated: boolean;
};

/** 保存先カレンダーにある、終わった記録。 */
export type GuessRecord = { title: string; start: string; end: string };

export type GuessRunning = { title: string; startedAt: string; travelId?: string | null } | null;

export type ActivityGuess = {
  /** 同じ推測を見分ける鍵。「違う」を押した推測を出さないために端末へ覚える。 */
  key: string;
  presetId: string;
  title: string;
  /** 記録を始める時刻（ISO 8601）。推測の根拠の時刻を、前の記録と重ならないよう後ろへ寄せたもの。 */
  startAt: string;
  /** 記録中の移動から切り替えるか。 */
  switching: boolean;
  /** 移動を推測したときの移動。始めた記録をこの移動へ紐づける。 */
  travelId: string | null;
  /** 推測の根拠を利用者向けに書いた文。 */
  reason: string;
};

export type GuessInput = {
  now: Date;
  running: GuessRunning;
  presets: GuessPreset[];
  travels: GuessTravel[];
  events: GuessEvent[];
  records: GuessRecord[];
  /** 時刻を利用者のタイムゾーンで「8:40」の形にする。 */
  formatTime: (iso: string) => string;
};

/** 記録中の1件が移動か（移動に紐づく・「移動」の項目）。 */
export function isTravelRunning(running: GuessRunning): boolean {
  if (!running) return false;
  return Boolean(running.travelId) || running.title.trim() === TRAVEL_ACTIVITY_TITLE;
}

/**
 * 予定に当たる記録の項目。勤務の自動生成予定は「仕事」、ほかは予定名が項目名と一致するもの、
 * 無ければ予定名に含まれるいちばん長い項目名。
 */
export function matchPresetForEvent(event: GuessEvent, presets: GuessPreset[]): GuessPreset | null {
  if (event.workGenerated) {
    const work = presets.find((preset) => preset.name.trim() === WORK_ACTIVITY_TITLE);
    if (work) return work;
  }

  const title = event.title.trim();
  if (!title) return null;

  const exact = presets.find((preset) => preset.name.trim() === title);
  if (exact) return exact;

  let best: GuessPreset | null = null;
  for (const preset of presets) {
    const name = preset.name.trim();
    if (name.length < MIN_PARTIAL_MATCH_LENGTH) continue;
    if (!title.includes(name)) continue;
    if (!best || name.length > best.name.trim().length) best = preset;
  }
  return best;
}

/**
 * 記録中の移動に当たる移動。紐づいていればその移動、無ければ記録の時間帯に重なり、
 * いちばん後に到着する移動。
 */
export function findRunningTravel(
  running: GuessRunning,
  travels: GuessTravel[],
  now: Date,
): GuessTravel | null {
  if (!running) return null;
  if (running.travelId) {
    return travels.find((travel) => travel.id === running.travelId) ?? null;
  }
  const startedAt = new Date(running.startedAt).getTime();
  let best: GuessTravel | null = null;
  for (const travel of travels) {
    const depart = new Date(travel.departAt).getTime();
    const arrive = new Date(travel.arriveAt).getTime();
    if (depart > now.getTime() || arrive < startedAt) continue;
    if (!best || arrive > new Date(best.arriveAt).getTime()) best = travel;
  }
  return best;
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * 記録を始める時刻。根拠の時刻・記録中の開始の1分後・直前の記録の終了のうち最も後にし、
 * いまより後にはしない（前の記録を締める時刻より前・未来はサービス側で断られる）。
 */
function clampStart(base: number, input: GuessInput): number {
  const now = input.now.getTime();
  let start = base;
  if (input.running) start = Math.max(start, new Date(input.running.startedAt).getTime() + 60_000);
  for (const record of input.records) {
    const end = new Date(record.end).getTime();
    if (end <= now) start = Math.max(start, end);
  }
  return Math.min(start, now);
}

/** 同じ項目の記録が、その時間帯にすでにあるか（昼の中断のあとなどに、同じ時間帯を二重に作らない）。 */
function alreadyRecorded(
  title: string,
  range: { start: number; end: number },
  records: GuessRecord[],
): boolean {
  return records.some(
    (record) =>
      record.title.trim() === title.trim() &&
      overlaps(range, { start: new Date(record.start).getTime(), end: new Date(record.end).getTime() }),
  );
}

function travelLabel(travel: GuessTravel): string {
  return `${travel.origin || "現在地"} → ${travel.destination}`;
}

/** いまの状況から、推測を1つ返す。当てはまらなければ null。 */
export function guessActivity(input: GuessInput): ActivityGuess | null {
  const now = input.now.getTime();
  const running = input.running;

  // 口を出すのは、何も記録していないか、記録中の移動の到着予定を過ぎたときだけ。
  let runningTravel: GuessTravel | null = null;
  if (running) {
    if (!isTravelRunning(running)) return null;
    runningTravel = findRunningTravel(running, input.travels, input.now);
    // どの移動か分からない・まだ移動中なら、終わったとは言えない。
    if (!runningTravel || new Date(runningTravel.arriveAt).getTime() > now) return null;
  }

  // 移動の時間帯なのに何も記録していない → 「移動」を出発時刻から。
  if (!running) {
    const travelPreset = input.presets.find((preset) => preset.name.trim() === TRAVEL_ACTIVITY_TITLE);
    const current = input.travels.find(
      (travel) => new Date(travel.departAt).getTime() <= now && now < new Date(travel.arriveAt).getTime(),
    );
    if (travelPreset && current) {
      const depart = new Date(current.departAt).getTime();
      if (!alreadyRecorded(travelPreset.name, { start: depart, end: now }, input.records)) {
        return {
          key: `travel:${current.id}:${current.departAt}`,
          presetId: travelPreset.id,
          title: travelPreset.name,
          startAt: new Date(clampStart(depart, input)).toISOString(),
          switching: false,
          travelId: current.id,
          reason: `移動（${travelLabel(current)} ${input.formatTime(current.departAt)}〜${input.formatTime(current.arriveAt)}）の時間です。`,
        };
      }
    }
  }

  // いまを含む予定のうち、記録の項目に当たるもの。複数あれば後に始まったもの（より細かい予定）を採る。
  const candidates = input.events
    .map((event) => ({ event, preset: matchPresetForEvent(event, input.presets) }))
    .filter(
      (entry): entry is { event: GuessEvent; preset: GuessPreset } =>
        entry.preset !== null &&
        new Date(entry.event.start).getTime() <= now &&
        now < new Date(entry.event.end).getTime() &&
        entry.preset.name.trim() !== running?.title.trim(),
    )
    .filter(
      ({ event, preset }) =>
        !alreadyRecorded(
          preset.name,
          { start: new Date(event.start).getTime(), end: new Date(event.end).getTime() },
          input.records,
        ),
    )
    .sort((a, b) => new Date(b.event.start).getTime() - new Date(a.event.start).getTime());

  const hit = candidates[0];
  if (!hit) return null;

  const eventStart = new Date(hit.event.start).getTime();
  const arrival = runningTravel ? new Date(runningTravel.arriveAt).getTime() : null;
  const base =
    arrival !== null && arrival >= eventStart - ARRIVAL_LEAD_MINUTES * 60_000 ? arrival : eventStart;

  const eventPart = `予定「${hit.event.title}」（${input.formatTime(hit.event.start)}〜${input.formatTime(hit.event.end)}）の時間です。`;
  const reason = runningTravel
    ? `移動（${travelLabel(runningTravel)}）の到着予定 ${input.formatTime(runningTravel.arriveAt)} を過ぎ、${eventPart}`
    : eventPart;

  return {
    key: `event:${hit.event.id}:${hit.event.start}:${hit.preset.name}`,
    presetId: hit.preset.id,
    title: hit.preset.name,
    startAt: new Date(clampStart(base, input)).toISOString(),
    switching: running !== null,
    travelId: null,
    reason,
  };
}

// ---- プッシュ通知（docs/spec.md §32） ----

export type GuessNotificationDraft = {
  dedupeKey: string;
  scheduledAt: Date;
  title: string;
  body: string;
};

const DEDUPE_PREFIX = "activity-guess:";
/** NotificationJob.dedupeKey の上限（VarChar(191)）。 */
const DEDUPE_KEY_LIMIT = 191;

/**
 * 到着予定の10分後に「◯◯を記録しますか？」を送る下書き。
 * 到着予定の40分後までに始まり、到着予定の10分後より後に終わる予定が記録の項目に当たる移動だけを
 * 対象にする。予定が到着予定より後に始まるなら開始の10分後（20分未満の予定は中間の時刻。
 * どちらも到着予定の10分後より早くはしない）に送る。
 */
export function planGuessNotifications(input: {
  now: Date;
  windowEnd: Date;
  presets: GuessPreset[];
  travels: GuessTravel[];
  events: GuessEvent[];
  formatTime: (iso: string) => string;
}): GuessNotificationDraft[] {
  const drafts: GuessNotificationDraft[] = [];

  for (const travel of input.travels) {
    const arrive = new Date(travel.arriveAt).getTime();
    if (Number.isNaN(arrive)) continue;
    const at = arrive + GUESS_NOTIFY_DELAY_MINUTES * 60_000;
    if (at > input.windowEnd.getTime()) continue;

    const hit = input.events
      .map((event) => ({ event, preset: matchPresetForEvent(event, input.presets) }))
      .filter((entry): entry is { event: GuessEvent; preset: GuessPreset } => {
        if (!entry.preset) return false;
        // 移動のあとに「移動」を勧めても意味が無い
        if (entry.preset.name.trim() === TRAVEL_ACTIVITY_TITLE) return false;
        const start = new Date(entry.event.start).getTime();
        const end = new Date(entry.event.end).getTime();
        return start <= at + ARRIVAL_LEAD_MINUTES * 60_000 && at < end && start >= arrive - 12 * 3_600_000;
      })
      .sort((a, b) => new Date(b.event.start).getTime() - new Date(a.event.start).getTime())[0];
    if (!hit) continue;

    // 予定が到着より後に始まるなら、その開始の10分後（勧める項目の時間になってから）。
    // 短い予定は終わってから届かないよう、予定の中間の時刻より遅くしない。
    const start = new Date(hit.event.start).getTime();
    const end = new Date(hit.event.end).getTime();
    const scheduledAt = Math.max(at, Math.min(start + GUESS_NOTIFY_DELAY_MINUTES * 60_000, (start + end) / 2));
    // 到着の10分後を過ぎていても、送信予定が先なら残す。落とすと再計画で下書きが消える。
    if (scheduledAt <= input.now.getTime()) continue;

    drafts.push({
      dedupeKey: buildGuessDedupeKey(travel.id, travel.arriveAt, hit.preset.name),
      scheduledAt: new Date(scheduledAt),
      title: `「${hit.preset.name}」を記録しますか？`,
      body: `移動（${travelLabel(travel)}）の到着予定 ${input.formatTime(travel.arriveAt)} を過ぎ、予定「${hit.event.title}」の時間です。`,
    });
  }

  return drafts;
}

/** 通知の鍵。送る直前に、勧めた項目を読み戻すために項目名を末尾へ入れる。 */
export function buildGuessDedupeKey(travelId: string, arriveAt: string, title: string): string {
  return `${DEDUPE_PREFIX}${travelId}:${new Date(arriveAt).getTime()}:${title}`.slice(0, DEDUPE_KEY_LIMIT);
}

/** 通知の鍵から勧めた項目名を読む。推測の通知の鍵でなければ null。 */
export function parseGuessDedupeKey(key: string): { travelId: string; title: string } | null {
  if (!key.startsWith(DEDUPE_PREFIX)) return null;
  const rest = key.slice(DEDUPE_PREFIX.length);
  const first = rest.indexOf(":");
  const second = first < 0 ? -1 : rest.indexOf(":", first + 1);
  if (first < 0 || second < 0) return null;
  const title = rest.slice(second + 1);
  if (!title) return null;
  return { travelId: rest.slice(0, first), title };
}

/**
 * 送る直前の見直し。カードと同じく「何も記録していない／記録中が移動」のときだけ送り、
 * 勧める項目をすでに記録していれば送らない（下書きは送る時刻より前に作られている）。
 */
export function shouldSendGuessNotification(running: GuessRunning, title: string): boolean {
  if (!running) return true;
  if (running.title.trim() === title.trim()) return false;
  return isTravelRunning(running);
}
