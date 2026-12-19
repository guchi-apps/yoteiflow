import { ensureStationSuffix } from "@/lib/station-name";

/**
 * Yahoo!乗換案内の「共有 ▸ コピー」で得られる経路のテキストを読む（docs/spec.md §29）。
 *
 * **ここから外部へは問い合わせない。** Yahoo!路線情報は「情報や画面の二次利用については
 * 原則としてご遠慮いただいております」としており、結果ページをDaySpanが取得して読むことは
 * できない。駅すぱあとの結果ページの読み取りを見送ったのと同じ判断（§29「取得元の選定」）。
 * 読むのは、利用者が自分で選び自分でコピーした文字列だけにする。
 *
 * 受け取る文字列の形（アプリの共有 ▸ コピー）:
 *
 * ```
 * 草津(滋賀県) ⇒ 高槻
 * 2026年8月28日(金)
 * 20:58 ⇒ 21:46
 * ------------------------------
 * 所要時間 48分
 * 運賃[IC優先] 750円
 * 乗換 0回
 * 距離 43.8 km
 * ------------------------------
 *
 * ■草津(滋賀県)
 * ↓ 20:58〜21:21
 * ↓ ＪＲ琵琶湖線 姫路行
 * ↓ 4・5番線着
 * ▼[乗換不要] 京都
 * ↓ 21:24〜21:46
 * ↓ ＪＲ京都線 姫路行
 * ■高槻
 *
 * [Yahoo!乗換案内]
 * ↓ アプリのダウンロードはこちらから
 * https://transit.yahoo.co.jp/smartphone/app/
 *
 * ※定期代やチケット設定が含まれた検索結果は個人の設定に依存するため、上記の文面やリンク先の
 * 経路・料金が、送信元と受取先で一致しない場合がございますのでご注意ください。
 * ```
 *
 * メモへ入れるのは、この `[Yahoo!乗換案内]` より前の部分をそのまま（`noteText`）。
 * 要約への作り替えはしない（issue #498）。
 */

export type YahooTransitRoute = {
  /** 出発・到着時刻（`HH:MM`）。この2つが読めなければ、そもそも取り込まない。 */
  departTime: string;
  arriveTime: string;
  /**
   * 検索した日。**入力欄の日付を差し替えるためには使わない。**
   * 移動の日と食い違っているときに、そう知らせるためだけに持つ。
   */
  searchedDate: { year: number; month: number; day: number } | null;
  /** 「所要時間 48分」の値。時刻から計算した分数と食い違うときは時刻を優先する。 */
  minutes: number | null;
  transitCount: number | null;
  fromStation: string | null;
  toStation: string | null;
  /**
   * メモへそのまま入れる経路の生テキスト。貼り付けた文字列からアプリの案内文・注意書き
   * （`[Yahoo!乗換案内]` 以降）だけを取り除き、それ以外は要約せずそのまま使う（issue #498）。
   * 所要時間・運賃・距離・号車/番線・運賃内訳・共有URL・乗換駅名などを、要約への作り替えで
   * 落とさないため。
   */
  noteText: string;
  /**
   * 始点側・終点側の最初／最後の区間がすでに徒歩か（座標・住所で検索したドアtoドアの経路。issue #1463）。
   * 駅から駅の経路なら false。区間を読めない経路は判別できないため true にして、徒歩を足さない側へ倒す。
   */
  walkAtStart: boolean;
  walkAtEnd: boolean;
  /**
   * 始点・終点の隣の区間が鉄道か（issue #1639）。出発地・目的地欄に「高槻」ではなく「高槻駅」と入れるための判定で、
   * 区間の路線名から鉄道だと言える（バス・飛行機・船・徒歩の語を含まない）ときだけ true。
   */
  railAtStart: boolean;
  railAtEnd: boolean;
};

/**
 * 経路全体の発着時刻の行（`20:58 ⇒ 21:46`）。
 *
 * **波ダッシュ（`〜`）は受けない。** 区間ごとの行（`↓ 20:58〜21:21`）が同じ形になり、
 * 最初の乗車区間の終わりを到着時刻として拾ってしまう。矢印だけに絞れば、
 * 当たった行は経路全体の要約に限られる。
 */
const RANGE = /(\d{1,2}):(\d{2})\s*(?:⇒|=>|→|➡|▶)\s*(\d{1,2}):(\d{2})/;

/** 単独の時刻。上の形に当たらないとき（Webからのなぞりコピー）の受け皿に使う。 */
const TIME = /(\d{1,2}):(\d{2})/g;

const DATE = /(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/;
const MINUTES = /所要時間\s*(?:(\d+)\s*時間)?\s*(?:(\d+)\s*分)?/;
const TRANSFERS = /乗換\s*(\d+)\s*回/;

/**
 * 経路のテキストを読む。読めなければ null（呼び出し元は何も書き換えない）。
 *
 * **必須なのは発着時刻だけ。** 日付・所要時間・乗換回数・駅名は、読めれば取り込み結果の
 * 表示・出発地目的地欄に使うだけで、欠けても取り込みそのものは成り立つ。Yahoo!側の文面が
 * 変わったときに、1項目の欠けで時刻まで失わないようにするため（trainrouteの応答の
 * 読み方と同じ扱い）。`noteText` はこれらと違い、案内文を切り落とすだけで他の項目の
 * 読み取り結果に依存しないため、発着時刻さえ読めれば常に入る。
 */
export function parseYahooTransitRoute(text: string): YahooTransitRoute | null {
  if (!text.trim()) return null;

  // アプリの案内文・注意書きは経路ではない。ここから下は拾わない。
  // 行頭が「※」の行（運賃欄の注記など）だけでは区切らない。経路詳細の途中にも現れうるため、
  // そこで区切ると乗換回数・駅名・路線名まで消えてしまう（issue #491）。
  const body = text.split(/\[Yahoo!乗換案内\]/)[0];
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

  const times = readTimes(lines);
  if (!times) return null;

  const stations = readStations(lines);

  return {
    departTime: times.departTime,
    arriveTime: times.arriveTime,
    searchedDate: readDate(body),
    minutes: readMinutes(body),
    transitCount: readTransfers(body),
    fromStation: stations.at(0) ?? null,
    toStation: stations.length > 1 ? (stations.at(-1) ?? null) : null,
    noteText: body.trim(),
    ...readEdgeWalks(lines),
    ...readEdgeRails(lines),
  };
}

// 鉄道ではない区間の目印。路線名の行にこれらを含むときは、始点・終点を駅とは決めない。
const NON_RAIL_LEG = /徒歩|バス|航空|空港|フェリー|船|ＡＮＡ|ＪＡＬ|ANA|JAL|タクシー/;
// 鉄道だと確認できる路線名の語。ここに当たらない手段（路面電車・ロープウェイなど）は駅と決めない。
const RAIL_LEG = /線|新幹線|電鉄|鉄道|地下鉄|メトロ|ライン|特急|ＪＲ|JR|モノレール|ライトレール|新交通|ゆりかもめ|ニュートラム|ライナー/;

function readEdgeRails(lines: string[]): { railAtStart: boolean; railAtEnd: boolean } {
  const marks = lines.flatMap((line, index) => (line.startsWith("■") || line.startsWith("▼") ? [index] : []));
  if (marks.length < 2) return { railAtStart: false, railAtEnd: false };
  // 区間の行（`↓ ＪＲ京都線 姫路行`）のうち、時刻・番線の行を除いたものが路線名。
  const isRail = (from: number, to: number) => {
    const legs = lines
      .slice(from + 1, to)
      .filter((line) => line.startsWith("↓") && !/^↓\s*\d{1,2}:\d{2}/.test(line) && !/番線|番のりば/.test(line));
    return legs.length > 0 && legs.some((line) => RAIL_LEG.test(line)) && !legs.some((line) => NON_RAIL_LEG.test(line));
  };
  return {
    railAtStart: isRail(marks[0], marks[1]),
    railAtEnd: isRail(marks[marks.length - 2], marks[marks.length - 1]),
  };
}

/**
 * 始点（先頭の `■`／`▼`）から次の印まで、終点（最後の印）の直前の印から終点までに「徒歩」の行があるか。
 * 印が2つ未満で区間を取り出せないときは両側とも true（足さない）にする。
 */
function readEdgeWalks(lines: string[]): { walkAtStart: boolean; walkAtEnd: boolean } {
  const marks = lines.flatMap((line, index) => (line.startsWith("■") || line.startsWith("▼") ? [index] : []));
  if (marks.length < 2) return { walkAtStart: true, walkAtEnd: true };
  const hasWalk = (from: number, to: number) => lines.slice(from + 1, to).some((line) => line.includes("徒歩"));
  return {
    walkAtStart: hasWalk(marks[0], marks[1]),
    walkAtEnd: hasWalk(marks[marks.length - 2], marks[marks.length - 1]),
  };
}

/**
 * 出発・到着時刻を決める。
 *
 * まず `20:58 ⇒ 21:46` の行を探す。この形は経路の要約そのもので、区間ごとの時刻
 * （`↓ 20:58〜21:21`）と取り違えようがない。**先頭の1つだけを採る**のは、
 * 区間の行も同じ形を持つため（`〜` を許すぶん、2つ目以降は乗車区間になる）。
 *
 * 当たらなければ、文字列中の時刻を出現順に拾って最初と最後を採る。Webの結果ページを
 * なぞってコピーした場合はこちらに落ちる。
 */
function readTimes(lines: string[]): { departTime: string; arriveTime: string } | null {
  for (const line of lines) {
    const matched = RANGE.exec(line);
    if (matched) {
      return {
        departTime: toTime(matched[1], matched[2]),
        arriveTime: toTime(matched[3], matched[4]),
      };
    }
  }

  const found = [...lines.join("\n").matchAll(TIME)];
  if (found.length < 2) return null;

  const first = found[0];
  const last = found[found.length - 1];
  return { departTime: toTime(first[1], first[2]), arriveTime: toTime(last[1], last[2]) };
}

function toTime(hour: string, minute: string): string {
  return `${hour.padStart(2, "0")}:${minute}`;
}

function readDate(text: string): YahooTransitRoute["searchedDate"] {
  const matched = DATE.exec(text);
  if (!matched) return null;
  return { year: Number(matched[1]), month: Number(matched[2]), day: Number(matched[3]) };
}

/** 「所要時間 1時間48分」「所要時間 48分」の両方を受ける。 */
function readMinutes(text: string): number | null {
  const matched = MINUTES.exec(text);
  if (!matched) return null;
  const hours = matched[1] ? Number(matched[1]) : 0;
  const minutes = matched[2] ? Number(matched[2]) : 0;
  const total = hours * 60 + minutes;
  return total > 0 ? total : null;
}

function readTransfers(text: string): number | null {
  const matched = TRANSFERS.exec(text);
  return matched ? Number(matched[1]) : null;
}

/**
 * 乗降駅・乗換駅。`■` が始点と終点、`▼` が乗換駅。
 *
 * `▼[乗換不要] 京都` のように角括弧の注記が付くため、先頭の記号ごと落とす。
 */
function readStations(lines: string[]): string[] {
  return lines
    .filter((line) => line.startsWith("■") || line.startsWith("▼"))
    .map((line) => line.replace(/^[■▼]\s*/, "").replace(/^\[[^\]]*\]\s*/, "").trim())
    .filter((name) => name !== "");
}

/**
 * 読み取った経路を入力欄の値（`YYYY-MM-DDTHH:mm`）にする。
 *
 * **日付は動かさない。** 基準は入力欄の出発日で、Yahoo!側が検索した日は使わない。
 * 「今から」検索した結果をそのまま入れると、来週の予定の移動が今日へ飛び、
 * ダイアログを閉じたあとでは気付けない（検索日が違うことは呼び出し元が報せに添える）。
 *
 * 到着が出発より前になる経路（終電など）は、日をまたいだものとして到着を翌日にする。
 */
export function yahooRouteFields(
  route: YahooTransitRoute,
  baseDate: string,
): { departAt: string; arriveAt: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(baseDate)) return null;

  const arriveDate = route.arriveTime <= route.departTime ? nextDay(baseDate) : baseDate;
  return {
    departAt: `${baseDate}T${route.departTime}`,
    arriveAt: `${arriveDate}T${route.arriveTime}`,
  };
}

/** 翌日の日付キー。 */
function nextDay(dateKey: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

/**
 * 検索した日を入力欄の日付キー（`YYYY-MM-DD`）にする。読めていなければ null。
 *
 * **予定に紐づかない新規の移動でだけ使う（呼び出し元の判断）。** 紐づく移動では
 * 「日付は動かさない」原則（`yahooRouteFields()`）のまま、入力欄の日付を基準にし続ける。
 */
export function yahooSearchedDateKey(route: YahooTransitRoute): string | null {
  const searched = route.searchedDate;
  if (!searched) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${searched.year}-${pad(searched.month)}-${pad(searched.day)}`;
}

/**
 * 出発地・目的地欄へそのまま入れるための駅名。
 *
 * `readStations()` が返す駅名には、同名駅を区別する `(都道府県)` の注記が付くことがある
 * （例: `草津(滋賀県)`）。メモ（`noteText`）にはこの注記ごと残したいが、出発地・目的地欄に
 * 入れると `splitNameAndAddress()`（`place-text.ts`）が丸括弧の中の都道府県名を住所の一部と
 * 誤認し、次にYahoo!乗換案内を開くときの地点解決が崩れる。欄に入れる用途だけ、末尾の注記を落とす。
 */
export function yahooStationName(station: string): string {
  return station.replace(/[（(][^（）()]*[）)]\s*$/, "").trim();
}

/**
 * 出発地・目的地欄へ入れる駅名に「駅」を補う（issue #1639）。Yahoo!は「高槻」のように「駅」を付けずに返し、
 * そのまま欄へ入れると詳細画面のGoogleマップ検索で高槻市が当たる。鉄道の駅と分かるとき（`rail`）だけ補い、
 * すでに駅・空港・港・停留所・前などで終わる名前、バス停・空港・徒歩の起終点は触らない。
 */
export function yahooPlaceName(station: string, rail: boolean): string {
  const name = yahooStationName(station);
  if (!rail || name === "") return name;
  if (/(駅|空港|港|停|前|ターミナル|バス停|センター)$/.test(name)) return name;
  return ensureStationSuffix(name) ?? name;
}

/** 途中駅（出発・到着を除く乗換駅・乗降駅）。メモの何行目か・再検索に使う駅名と発車時刻を持つ。 */
export type YahooRouteStop = {
  /** メモを改行で分けたときの行番号（0始まり）。 */
  lineIndex: number;
  /** Yahoo!へ渡す駅名。`▼[乗換不要]` の前置きと末尾の `(都道府県)`・`(路線名)` の注記を落としたもの。 */
  station: string;
  /** その駅の発車時刻（`HH:MM`）。駅の直後の `↓ 16:44〜16:48` の前半。読めなければ null。 */
  departTime: string | null;
  /** 経路の始点の発車を0日目として、日をまたいだ日数。 */
  dayOffset: number;
  /** その駅への到着時刻（`HH:MM`）。直前の区間 `↓ 16:30〜16:42` の後半。読めなければ null（issue #1642）。 */
  arriveTime: string | null;
  /** 到着時刻の日数（`dayOffset` と同じ基準）。 */
  arriveDayOffset: number;
  /**
   * 経路の最初の印（出発駅）かどうか（issue #1645）。出発駅から再検索すると今の移動を更新し、
   * 途中駅からは新しい移動を足す。返却配列の先頭とは限らない（途中駅だけを返す読み方がある）ため、印の順で決める。
   */
  isOrigin: boolean;
};

const SEGMENT_TIME = /^↓?\s*(\d{1,2}):(\d{2})\s*[〜~～](?:\s*(\d{1,2}):(\d{2}))?/;
/** 発車と到着が別の行になる形（`｜ 06:32発`・`｜ 06:49着`・issue #1763）。 */
const BAR_TIME = /^[｜|]\s*(\d{1,2}):(\d{2})\s*(発|着)$/;

/**
 * 経路のメモから途中駅（issue #1515）。先頭の印が出発、末尾の印が到着で、その間の `■`／`▼` が途中駅。
 *
 * 途中駅から先を調べ直すボタンの置き場所を決めるための読み取りで、経路として読めない
 * メモ（印が3つ未満）は空配列を返す。発車時刻が読めない駅も含め、時刻は null のまま返す
 * （遅れたときに利用者が直せるよう、ボタンは隠さない）。時刻が前の駅より戻ったら日をまたいだと数える。
 */
export function readYahooRouteStops(text: string): YahooRouteStop[] {
  return readStopsFrom(text, 3, 1);
}

/**
 * 再検索ボタンを置く駅（issue #1640）。出発駅から始まり、到着駅は含まない。
 *
 * `readYahooRouteStops()` は旧メモの判定・既定の開閉にも使われるため変えず、ボタンの置き場所だけを
 * こちらで決める。出発駅は、直後に `↓ HH:MM〜` の発車時刻の行があるときだけ含める
 * （■を2行書いただけの手書きメモに出さないため）。乗換の無い2駅の経路でも出発駅は返る。
 */
export function readYahooRouteRestartPoints(text: string): YahooRouteStop[] {
  const stops = readStopsFrom(text, 2, 0);
  const first = stops.at(0);
  if (!first || first.departTime === null) return stops.slice(1);
  return stops;
}

/**
 * 旧データのメモが、経路の全文そのものか（issue #1763）。乗換のある経路（印が3つ以上）に加え、
 * 発車時刻の行がある直通（2駅）も含む。詳細画面と再検索の下書きが同じ判定を使う。直通だけ別扱いにすると、
 * 再検索で保存したあとに旧い経路がメモに残り、経路の詳細と二重になる。
 */
export function isYahooRouteText(text: string): boolean {
  return readYahooRouteStops(text).length > 0 || readYahooRouteRestartPoints(text).length > 0;
}

export type YahooRouteArrivalPoint = {
  /** 到着駅の行番号（`YahooRouteStop.lineIndex` と同じ基準）。 */
  lineIndex: number;
  /** 経路の到着時刻（`HH:MM`）。読めなければ null。 */
  arriveTime: string | null;
  arriveDayOffset: number;
  /** 検索の起点にする出発駅（今の移動を更新する扱いになる）。 */
  origin: YahooRouteStop;
};

/**
 * 到着駅の「再検索」（issue #2015）。出発駅を起点に、到着時刻を指定して経路全体を調べ直すための読み取り。
 * 到着駅が住所・現在地（ドアtoドア）、または出発駅の再検索が出せない経路では null。
 */
export function readYahooRouteArrivalPoint(text: string): YahooRouteArrivalPoint | null {
  const origin = readYahooRouteRestartPoints(text).find((stop) => stop.isOrigin);
  if (!origin || readYahooRouteEndpoints(text).destination === null) return null;
  const { last } = scanYahooRoute(text, 2, 0);
  return last ? { ...last, origin } : null;
}

function readStopsFrom(text: string, minMarks: number, skip: number): YahooRouteStop[] {
  return scanYahooRoute(text, minMarks, skip).stops;
}

function scanYahooRoute(
  text: string,
  minMarks: number,
  skip: number,
): { stops: YahooRouteStop[]; last: Omit<YahooRouteArrivalPoint, "origin"> | null } {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((line) => line.includes("[Yahoo!乗換案内]"));
  const body = end === -1 ? lines : lines.slice(0, end);

  const marks = body.flatMap((line, index) => {
    const trimmed = line.trim();
    return trimmed.startsWith("■") || trimmed.startsWith("▼") ? [index] : [];
  });
  if (marks.length < minMarks) return { stops: [], last: null };

  let previous = -1;
  let dayOffset = 0;
  // 直前の区間の到着（次の駅への到着時刻）。次のループで、その駅の arriveTime になる
  let pendingArrive: { time: string; dayOffset: number } | null = null;
  const stops: YahooRouteStop[] = [];

  marks.slice(0, -1).forEach((mark, order) => {
    const next = marks[order + 1];
    let departTime: string | null = null;
    let arrive: { hour: string; minute: string } | null = null;
    for (const line of body.slice(mark + 1, next)) {
      const bar = BAR_TIME.exec(line.trim());
      if (bar) {
        if (bar[3] === "発") departTime = toTime(bar[1], bar[2]);
        else arrive = { hour: bar[1], minute: bar[2] };
        continue;
      }
      const matched = SEGMENT_TIME.exec(line.trim());
      if (matched) {
        departTime = toTime(matched[1], matched[2]);
        if (matched[3] !== undefined) arrive = { hour: matched[3], minute: matched[4] };
        break;
      }
    }

    if (departTime) {
      const minutes = Number(departTime.slice(0, 2)) * 60 + Number(departTime.slice(3, 5));
      if (previous !== -1 && minutes < previous) dayOffset += 1;
      previous = minutes;
    }

    const arrivedHere = pendingArrive;
    if (departTime && arrive) {
      const arriveMinutes = Number(arrive.hour) * 60 + Number(arrive.minute);
      pendingArrive = {
        time: toTime(arrive.hour, arrive.minute),
        dayOffset: dayOffset + (arriveMinutes < previous ? 1 : 0),
      };
    } else {
      pendingArrive = null;
    }

    if (order < skip) return;
    const station = yahooStationName(
      body[mark].trim().replace(/^[■▼]\s*/, "").replace(/^\[[^\]]*\]\s*/, ""),
    );
    if (station === "") return;
    stops.push({
      lineIndex: mark,
      station,
      departTime,
      dayOffset,
      arriveTime: arrivedHere?.time ?? null,
      arriveDayOffset: arrivedHere?.dayOffset ?? dayOffset,
      isOrigin: order === 0,
    });
  });

  // ループの最後に残った到着が、末尾の印（到着駅）のもの
  const final = pendingArrive as { time: string; dayOffset: number } | null;
  return {
    stops,
    last: {
      lineIndex: marks[marks.length - 1],
      arriveTime: final?.time ?? null,
      arriveDayOffset: final?.dayOffset ?? dayOffset,
    },
  };
}

/**
 * 経路の詳細を、再検索駅までに切り詰める（issue #1642）。最初の駅の行から再検索駅の手前までを残し、その駅を終点の行
 * （`■駅名`）にして、広告・注記（`[Yahoo!乗換案内]` 以降）は落とす。行番号は `readYahooRouteStops` の
 * `lineIndex`（広告文言を除いた本文の行）。経路として読めない・行が範囲外なら null（呼び出し側は
 * 経路の詳細を空にする）。
 */
export function truncateYahooRouteAt(text: string, lineIndex: number, station: string): string | null {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((line) => line.includes("[Yahoo!乗換案内]"));
  const body = end === -1 ? lines : lines.slice(0, end);
  if (lineIndex <= 0 || lineIndex >= body.length) return null;
  // 先頭の概要（全体の発着・所要時間・運賃・距離）は全区間の値で、切り詰めた経路には当てはまらないため落とす
  const first = body.findIndex((line) => /^[■▼]/.test(line.trim()));
  if (first === -1 || first >= lineIndex) return null;
  const head = body.slice(first, lineIndex);
  while (head.length > 0 && head[head.length - 1].trim() === "") head.pop();
  return [...head, `■${station}`].join("\n");
}

/**
 * 経路のメモから出発駅・到着駅（先頭と末尾の印・issue #1674）。
 *
 * 勤務の自動生成の移動は目的地が勤務先名（`名前 住所`）で保存され、実際の駅はメモ・経路の詳細にだけ残る。
 * 再検索で勤務先の住所を渡すと最寄り駅までで探せないため、経路の到着駅を検索に使う。
 * 印が2つ未満の経路、駅として読めない端（住所・座標・現在地のドアtoドア）は null を返し、呼び出し側が従来の値へ落とす。
 * 駅名は「駅」を補った表示用（`yahooPlaceName()`）。
 */
export function readYahooRouteEndpoints(text: string): { origin: string | null; destination: string | null } {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((line) => line.includes("[Yahoo!乗換案内]"));
  const body = end === -1 ? lines : lines.slice(0, end);
  const marks = body.filter((line) => /^[■▼]/.test(line.trim()));
  if (marks.length < 2) return { origin: null, destination: null };

  const read = (line: string): string | null => {
    const raw = line.trim().replace(/^[■▼]\s*/, "").replace(/^\[[^\]]*\]\s*/, "");
    const name = yahooPlaceName(raw, true);
    if (name === "" || /〒|\d+[-－ー]\d+|^現在地|^(北海道|東京都|大阪府|京都府|.{2,3}県)/.test(yahooStationName(raw))) return null;
    return name;
  };
  return { origin: read(marks[0]), destination: read(marks[marks.length - 1]) };
}
