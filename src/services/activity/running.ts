import { db } from "@/lib/db";
import { recordActivityUse } from "@/services/activity/presets";
import { getActivityCalendarId } from "@/services/activity/settings";
import { linkRecordToEvent, linkRecordToTravel } from "@/services/calendar/activity-event-links";
import { clearTodayEventsCache } from "@/services/activity/today-cache";
import { notifyMorrowActivity } from "@/services/morrow/activity-events";
import { createEvent } from "@/services/google-calendar/events";
import { SETTING_ORDER } from "@/services/google-calendar/settings";
import { resolveGoogleAccountForCalendar } from "@/services/calendar/write-context";
import type { ActivitySavedRange, RunningActivityItem } from "@/types/activity";

/**
 * 記録の最短の長さ（分）。
 *
 * 押し間違えてすぐ止めると開始と終了が同じ時刻になり、Googleは長さの無い予定を受け付けない。
 * 記録した事実は残したいので、断らずにこの長さまで伸ばす。
 */
export const MIN_ACTIVITY_MINUTES = 1;

/**
 * 指定された時刻が未来でも「いま」として受け入れる幅（ミリ秒）。
 *
 * 時刻の入力欄は分単位で、押した時点の分をそのまま初期値に入れる。端末の時計が数秒進んで
 * いるだけで断ると、「いま」を指定しただけの操作が通らなくなる。これより先は利用者の
 * 入れ間違いとして断る（記録は過ぎた時間の事実で、まだ経っていない時間は記録できない）。
 */
const FUTURE_TOLERANCE_MS = 60_000;

/** 開始の再送を同じ操作とみなす、記録中の開始時刻との差の幅（issue #974）。 */
const DUPLICATE_START_TOLERANCE_MS = 30_000;

/**
 * 記録の時刻として受け取った値を、実際に使う時刻へ直す。
 *
 * 未来はこの幅までなら現在時刻へ丸め、それより先は断る。丸めた結果は経過時間0分として
 * 画面に出るため、指定が効いていないことは見て分かる。
 *
 * ショートカット経由の睡眠（docs/spec.md §40）もここを通す。写しを置くと、
 * 押して記録した時刻とショートカットから送った時刻で、片方だけ規則が変わる。
 */
export function resolveRecordTime(at: Date, now: Date, label: "開始" | "終了"): Date {
  const ahead = at.getTime() - now.getTime();
  if (ahead <= 0) return at;
  if (ahead <= FUTURE_TOLERANCE_MS) return now;

  throw new ActivityTimeRangeError(
    `${label}時刻に未来の時刻は指定できません。`,
    "future_time",
  );
}

/**
 * 操作が向けられた記録が、いまサーバーにある記録と同じものかの前提条件（issue #974）。
 *
 * オフライン中にためた操作や、保存済みの古い画面からの操作は、サーバー上の「いま記録中のもの」へ
 * 無条件に効くと、その間に他の端末が始めた別の記録を止める・消す・書き換えてしまう。
 * 操作した時点の記録の開始時刻と項目名を添えてもらい、違えば何もせず `ActivityRecordChangedError`
 * を投げる（他の端末で処理済みとして扱える）。指定が無い従来の呼び出しは何も確かめない。
 */
export type ExpectedRunning = { startedAt: Date; title?: string };

function matchesExpected(
  running: { startedAt: Date; title: string },
  expected: ExpectedRunning | undefined,
): boolean {
  if (!expected) return true;
  if (running.startedAt.getTime() !== expected.startedAt.getTime()) return false;
  return expected.title === undefined || running.title === expected.title;
}

/** 進行中の記録。無ければ null。 */
export async function getRunningActivity(userId: string): Promise<RunningActivityItem | null> {
  const running = await db.runningActivity.findUnique({ where: { userId } });
  if (!running) return null;

  return {
    title: running.title,
    calendarId: running.calendarId,
    startedAt: running.startedAt.toISOString(),
    travelId: running.travelId,
  };
}

/**
 * 記録を始める。すでに記録中なら、それをその時刻で終わらせてから始める。
 *
 * 開始時刻は指定が無ければサーバーの時計で決める。押し忘れて後から始めるときのために
 * 指定も受けるが、端末の時計をそのまま信じるわけではなく、未来は受けない
 * （`resolveRecordTime`）。
 *
 * 前の記録の書き出しに失敗した場合は例外のまま抜け、新しい記録も始めない。
 * 始めてしまうと、書き出せなかったぶんが画面からも消えて取り戻せなくなるため。
 */
export async function startActivity(
  userId: string,
  input: {
    title: string;
    startedAt?: Date;
    travelId?: string;
    /** 予定の詳細から始めた場合の予定（issue #2029）。移動とは同時に持たない。 */
    planned?: { calendarId: string; eventId: string; title: string };
  },
): Promise<{ running: RunningActivityItem; saved: ActivitySavedRange | null }> {
  // 切り替えでは、前の記録の終わりと次の記録の始まりを同じ時刻にする。
  // それぞれで現在時刻を取ると、その間に何も記録していない数ミリ秒の隙間ができる。
  const now = new Date();
  const startedAt = input.startedAt ? resolveRecordTime(input.startedAt, now, "開始") : now;

  // オフライン中にためた開始の再送で、通信が切れる前にサーバーへ届いていた場合の二重送信を防ぐ
  // （issue #974）。同じ項目が同じ開始時刻で記録中なら、その記録をそのまま返す。
  // 通信が切れる前にサーバーが開始していた場合、サーバーの時計で決めた開始と端末の時刻の指定との間に
  // 数秒の差が出る。同じ項目で DUPLICATE_START_TOLERANCE_MS 以内なら同じ操作の再送とみなす。
  if (input.startedAt) {
    const current = await db.runningActivity.findUnique({ where: { userId } });
    if (
      current &&
      current.title === input.title &&
      Math.abs(current.startedAt.getTime() - input.startedAt.getTime()) <=
        DUPLICATE_START_TOLERANCE_MS
    ) {
      return {
        running: {
          title: current.title,
          calendarId: current.calendarId,
          startedAt: current.startedAt.toISOString(),
          travelId: current.travelId,
        },
        saved: null,
      };
    }
  }

  const saved = await stopRunningActivity(userId, startedAt, {
    earlierThanStartMessage:
      "開始時刻が、記録中の項目の開始より前です。記録中のものを先に停止するか、それより後の時刻を指定してください。",
  });

  const calendarId = await resolveActivityCalendarId(userId);
  if (!calendarId) {
    throw new ActivityCalendarNotFoundError();
  }

  const planned = input.travelId ? undefined : input.planned;
  const link = {
    travelId: input.travelId ?? null,
    plannedCalendarId: planned?.calendarId ?? null,
    plannedEventId: planned?.eventId ?? null,
    plannedTitle: planned?.title.slice(0, 191) ?? null,
  };

  const running = await db.runningActivity.upsert({
    where: { userId },
    create: { userId, title: input.title, calendarId, startedAt, ...link },
    // 切り替えでは前の記録の紐づけ先を引き継がない（issue #1839）
    update: { title: input.title, calendarId, startedAt, ...link },
  });

  await recordActivityUse(userId, running.title);

  void notifyMorrowActivity(userId, {
    type: "activity.started",
    row: running,
    occurredAt: running.startedAt,
  });

  return {
    running: {
      title: running.title,
      calendarId: running.calendarId,
      startedAt: running.startedAt.toISOString(),
      travelId: running.travelId,
    },
    saved: saved.status === "saved" ? saved.range : null,
  };
}

/**
 * 記録中の行が無い前提で置き、開始をMorrowへ知らせる。内部APIの開始（issue #1799）は前提の状態を
 * 守るため `startActivity()` を通らないので、通知をここに置いて漏れを防ぐ（issue #2037）。
 * すでに行があれば一意制約の例外になり、通知しない。
 */
export async function insertRunningActivity(data: {
  userId: string;
  title: string;
  calendarId: string;
  startedAt: Date;
}): Promise<void> {
  const row = await db.runningActivity.create({ data });

  void notifyMorrowActivity(data.userId, {
    type: "activity.started",
    row,
    occurredAt: row.startedAt,
  });
}

export type StopResult =
  | { status: "not_running" }
  | { status: "saved"; range: ActivitySavedRange };

/**
 * 記録を終わらせ、Google Calendarの予定にする。
 *
 * 終了時刻は指定が無ければ呼び出し側が渡す現在時刻。止め忘れに気付いたときのために
 * 指定も受けるが、開始より前の時刻は受けない（何時から何時までが決まらない）。
 *
 * 予定を作れた場合だけ進行中の行を消す。先に消すと、Googleが失敗したときに
 * 記録していた時間そのものが失われる。失敗は例外のまま呼び出し側へ返し、
 * 画面には外部APIが返した理由を出す（CLAUDE.md「外部APIの扱い」）。
 *
 * 消すのは読み取った行（`id`・開始時刻・項目名・保存先が読んだときのまま）に限る。停止と停止、または停止と切り替え
 * （`startActivity()` は内部でこれを呼ぶ）が重なると、どちらも同じ行を読める。
 * `userId` だけで絞って消すと、片方が予定を作り終えて消した時点でもう片方が
 * 作った新しい記録（切り替え先）まで巻き添えで消してしまう（issue #841）。
 * この条件の `deleteMany` を「この行を確保した」印として使い、行が無くて0件だった
 * ほう（＝もう片方が先に処理した）は `not_running` として抜けることで、予定の
 * 二重作成も防ぐ。
 *
 * 行は残っていて中身だけ変わっていた（読んだあとに開始時刻が直された）ときは、古い時刻の
 * 予定を作らず読み直す。`expected` と違えば `ActivityRecordChangedError`、前提の指定が
 * 無ければ直された内容で止める（issue #1799）。
 */
export async function stopRunningActivity(
  userId: string,
  endedAt: Date,
  /**
   * 終了時刻が開始より前だったときの断り文。
   * 切り替え（`startActivity`）ではこの時刻は「次の記録の開始」として指定されたもので、
   * 終了時刻を直したときと同じ文面を出すと、どの欄を直せばよいのか読めない。
   */
  options?: { earlierThanStartMessage?: string; expected?: ExpectedRunning },
): Promise<StopResult> {
  const running = await db.runningActivity.findUnique({ where: { userId } });
  if (!running) return { status: "not_running" };
  if (!matchesExpected(running, options?.expected)) throw new ActivityRecordChangedError();

  // 未来の扱いは開始と同じ。切り替え（startActivity）から来た時刻はそこで済ませてあるため、
  // ここで断るのは終了時刻を指定して止めたときだけになる。
  const requestedEnd = resolveRecordTime(endedAt, new Date(), "終了");

  // 開始と同じ時刻になるぶんは断らない。最短の長さまで伸ばせば記録として成り立ち、
  // 始めた直後に押し直したときの既存の扱い（MIN_ACTIVITY_MINUTES）と同じ結果になる。
  //
  // 比べる相手は開始そのものではなく、その分の頭にする。時刻の入力欄は分までしか持たず、
  // 開始が 01:10:45 のときに指定できるいちばん近い値は 01:10 になる。秒まで見て断ると、
  // 画面では受け付けた値がサーバーで断られる。
  const startMinute = Math.floor(running.startedAt.getTime() / 60_000) * 60_000;

  if (requestedEnd.getTime() < startMinute) {
    throw new ActivityTimeRangeError(
      options?.earlierThanStartMessage ??
        "終了時刻が記録の開始より前です。開始より後の時刻を指定してください。",
      "before_running",
    );
  }

  // 記録を始めたあとで保存先の「使用」がオフにされることもある。そのときもここで止まる。
  const target = await resolveGoogleAccountForCalendar(userId, running.calendarId);
  if (!target.ok) {
    throw new ActivityCalendarNotFoundError(target.reason);
  }

  // 予定のタイムゾーンは確保より前に読む。確保（行の削除）の後で読み取りに失敗すると、
  // 予定も作られず行も戻らないまま記録していた時間が失われる（issue #1800）。
  const uiSetting = await db.uiSetting.findUnique({ where: { userId } });

  // ここまでは読み取っただけで、行そのものには触れていない。ここから先だけを
  // 「確保できたときにしか進まない」区間にする。
  const claimed = await db.runningActivity.deleteMany({
    where: {
      id: running.id,
      startedAt: running.startedAt,
      title: running.title,
      calendarId: running.calendarId,
      // 読んだあとに紐づけ先が変わったら読み直す（issue #1839）
      travelId: running.travelId,
      plannedEventId: running.plannedEventId,
    },
  });
  if (claimed.count === 0) {
    const latest = await db.runningActivity.findUnique({ where: { userId } });
    if (latest?.id !== running.id) return { status: "not_running" };
    return stopRunningActivity(userId, endedAt, options);
  }

  const start = running.startedAt;
  const end = new Date(
    Math.max(requestedEnd.getTime(), start.getTime() + MIN_ACTIVITY_MINUTES * 60_000),
  );

  let created: { id: string };
  try {
    created = await createEvent(target.account, running.calendarId, {
      title: running.title,
      allDay: false,
      start: start.toISOString(),
      end: end.toISOString(),
      timeZone: uiSetting?.timeZone ?? "Asia/Tokyo",
    });
  } catch (error) {
    // 確保のために消した行を、失敗したときは同じidで元へ戻す。戻さないと、
    // Google側が失敗しただけで記録していた時間そのものが失われてしまう
    // （もう一度停止すれば保存をやり直せる、という既存の保証を保つ）。
    await db.runningActivity
      .create({
        data: {
          id: running.id,
          userId,
          title: running.title,
          calendarId: running.calendarId,
          startedAt: running.startedAt,
          travelId: running.travelId,
          plannedCalendarId: running.plannedCalendarId,
          plannedEventId: running.plannedEventId,
          plannedTitle: running.plannedTitle,
        },
      })
      .catch((restoreError: unknown) => {
        // 復元自体が失敗するのは、その間に別の記録が始まっていた（userIdの一意制約に
        // ぶつかった）ような稀なケース。元のGoogle書き込み失敗の理由を隠さないよう、
        // ここでは投げ直さずログにだけ残す。
        console.error(
          "[dayspan] failed to restore running activity after createEvent failure:",
          restoreError,
        );
      });
    throw error;
  }

  // ウィジェットの今日の合計は、Googleから取った予定を短時間持ち回して求めている。
  // いま作ったぶんが載るまで待たせると、画面では止まっているのに合計が増えない時間ができる。
  clearTodayEventsCache(userId);

  // 記録中に紐づけた移動・予定（issue #1810・#1839）へ、できた予定を紐づける。予定はもうできて
  // いるため、紐づけの保存に失敗しても停止は成功にする（失敗にすると、もう一度止められない）。
  const record = {
    calendarId: running.calendarId,
    eventId: created.id,
    title: running.title,
    start,
    end,
  };
  const logLinkError = (error: unknown) => {
    console.error("[dayspan] failed to link activity record:", error);
  };
  if (running.travelId) {
    await linkRecordToTravel(userId, running.travelId, record).catch(logLinkError);
  } else if (running.plannedEventId) {
    await linkRecordToEvent(
      userId,
      {
        calendarId: running.plannedCalendarId ?? "",
        eventId: running.plannedEventId,
        title: running.plannedTitle ?? "",
      },
      record,
    ).catch(logLinkError);
  }

  void notifyMorrowActivity(userId, {
    type: "activity.stopped",
    row: running,
    occurredAt: end,
  });

  return { status: "saved", range: { start: start.toISOString(), end: end.toISOString() } };
}

/**
 * 進行中の記録を、予定にせず取り消す。
 *
 * 押し間違えて始めた記録まで予定として残すと、消しにいく手間のほうが大きい。
 * 予定を作る前に捨てられる経路をここだけに用意する。
 */
export async function discardRunningActivity(
  userId: string,
  expected?: ExpectedRunning,
): Promise<boolean> {
  if (expected) {
    const current = await db.runningActivity.findUnique({ where: { userId } });
    if (!current) return false;
    if (!matchesExpected(current, expected)) throw new ActivityRecordChangedError();

    // 読んだ行（id）に限って消す。読んだあとに別の記録へ置き換わっていれば0件になる。
    const result = await db.runningActivity.deleteMany({ where: { id: current.id } });
    if (result.count > 0) {
      void notifyMorrowActivity(userId, {
        type: "activity.stopped",
        row: current,
        occurredAt: new Date(),
      });
    }
    return result.count > 0;
  }

  const before = await db.runningActivity.findUnique({ where: { userId } });
  const result = await db.runningActivity.deleteMany({ where: { userId } });
  if (result.count > 0 && before) {
    void notifyMorrowActivity(userId, {
      type: "activity.stopped",
      row: before,
      occurredAt: new Date(),
    });
  }
  return result.count > 0;
}

/**
 * 進行中の記録の開始時刻を直す。
 *
 * 記録は始めるときに押すものだが、押し忘れて後から気付くほうが多い。
 * 始めた時刻を直せないと、いったん止めてGoogle側で予定を直すことになる。
 */
export async function updateRunningActivityStart(
  userId: string,
  startedAt: Date,
  expected?: ExpectedRunning,
): Promise<RunningActivityItem | null> {
  // まだ来ていない時刻から記録していることにはできない（未来の扱いは開始・終了と同じ）。
  const resolved = resolveRecordTime(startedAt, new Date(), "開始");

  let where: { userId: string; id?: string } = { userId };
  if (expected) {
    const current = await db.runningActivity.findUnique({ where: { userId } });
    if (!current) return null;
    if (!matchesExpected(current, expected)) throw new ActivityRecordChangedError();
    where = { userId, id: current.id };
  }

  const result = await db.runningActivity.updateMany({
    where,
    data: { startedAt: resolved },
  });
  if (result.count === 0) return null;

  return getRunningActivity(userId);
}

/**
 * 保存先カレンダーを決める。
 *
 * 保存先は項目ごとではなく、記録全体で1つ（UiSetting.activityCalendarId）。指定されていれば
 * それを使い、無ければ予定作成の既定の保存先へ入れる。
 * 指定があってもそのユーザーの設定に無いカレンダー、および「使用」がオフのカレンダーは
 * 使わない（設定したあとにカレンダーを消した・共有を外された場合や、始めた時点では
 * 使用オンだったが後でオフにされた場合に、書けない保存先のまま止まらないようにするため）。
 */
export async function resolveActivityCalendarId(userId: string): Promise<string | null> {
  const preferred = await getActivityCalendarId(userId);

  if (preferred) {
    const owned = await db.calendarSetting.findFirst({
      where: { userId, calendarId: preferred, writeEnabled: true },
      select: { calendarId: true },
    });
    if (owned) return owned.calendarId;
  }

  const fallback = await db.calendarSetting.findFirst({
    where: { userId, writeEnabled: true },
    orderBy: [{ isCreateDefault: "desc" }, ...SETTING_ORDER],
    select: { calendarId: true },
  });

  return fallback?.calendarId ?? null;
}

/**
 * 書き込めるカレンダーが決まらない状態。Google未接続や、保存先を消したあとに起きる。
 *
 * 記録を始めたあとで保存先の「使用」がオフにされた場合も同じ経路に入る。文面を分けないと、
 * 消えたカレンダーを探しにいくことになる（実際は設定を戻せば保存できる）。
 */
export class ActivityCalendarNotFoundError extends Error {
  constructor(reason: "not_found" | "write_disabled" = "not_found") {
    super(
      reason === "write_disabled"
        ? "保存先のカレンダーが使用しない設定になっています。設定のGoogle Calendarで「使用」をオンにしてから、もう一度停止してください。"
        : "保存先のカレンダーが見つかりません。設定からGoogle Calendarを確認してください。",
    );
    this.name = "ActivityCalendarNotFoundError";
  }
}

/**
 * 指定された開始・終了の時刻が、記録として成り立たない状態。
 *
 * 未来の時刻、開始より前の終了時刻がこれに当たる。外部APIの失敗ではなく入力の問題なので、
 * 呼び出し側は400と、この文面をそのまま画面へ出す。
 *
 * `code` で理由を分ける（issue #974）。端末の時計が進んでいるだけの `future_time` は、
 * オフライン中にためた操作を現在時刻へ丸めて再送してよい。`before_running`（記録中の開始より前）は、
 * 他の端末があとから始めた記録と重なっているため、丸めて再送すると他の端末の記録を締めてしまう。
 */
export type ActivityTimeRangeCode = "future_time" | "before_running";

export class ActivityTimeRangeError extends Error {
  /** 理由。分けられない（睡眠など他経路の）ものは undefined。 */
  readonly code: ActivityTimeRangeCode | undefined;

  constructor(message: string, code?: ActivityTimeRangeCode) {
    super(message);
    this.name = "ActivityTimeRangeError";
    this.code = code;
  }
}

/**
 * 操作が向けられた記録が、いまの記録と違う（他の端末で止められた・別の記録に置き換わった）。
 * 呼び出し側は409を返し、キューの操作は「他で処理済み」として完了扱いにする。
 */
export class ActivityRecordChangedError extends Error {
  constructor() {
    super("この記録は他の端末ですでに変更されています。");
    this.name = "ActivityRecordChangedError";
  }
}
