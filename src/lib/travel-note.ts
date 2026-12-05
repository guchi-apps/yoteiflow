import { GENERATED_NOTE } from "@/lib/work-generated-note";
import { isYahooRouteText } from "@/lib/yahoo-transit-route";

/**
 * 移動のメモを書き換えるときに、自動生成の固定文（`GENERATED_NOTE`）と利用者のメモを
 * 取り違えないための純粋関数（issue #1853）。DBを読まない。
 */

/** 内部APIで保存できる移動のメモの上限（固定文の行を含む）。 */
export const MAX_TRAVEL_NOTE_LENGTH = 2000;

const normalize = (text: string) => text.replace(/\r\n?/g, "\n");

/** 固定文の行で前後に分ける。固定文が無ければ全体が `before`。 */
function splitAtMarker(note: string): { marked: boolean; before: string; after: string } {
  const lines = normalize(note).split("\n");
  const index = lines.findIndex((line) => line.trim() === GENERATED_NOTE);
  if (index === -1) return { marked: false, before: lines.join("\n").trim(), after: "" };
  return {
    marked: true,
    before: lines.slice(0, index).join("\n").trim(),
    after: lines.slice(index + 1).join("\n").trim(),
  };
}

/**
 * 勤務同期の移動のメモのうち、利用者が書いた部分。
 *
 * @param machineTexts 同期自身がメモへ書いたことのある文（旧形式は電車の経路全文＋固定文・#1465）。
 *   固定文より前がこれと完全に一致するときだけ捨てる。少しでも違えば利用者のメモとして残す。
 */
export function userMemoOfWorkTravel(note: string | null, machineTexts: readonly string[] = []): string {
  const { before, after } = splitAtMarker(note ?? "");
  const machine = machineTexts.map((text) => normalize(text).trim());
  const own = machine.includes(before) ? "" : before;
  return [own, after].filter(Boolean).join("\n");
}

/** 勤務同期が更新するときに保存するメモ。固定文の行を置き、利用者のメモは残す。 */
export function mergeWorkTravelNote(note: string | null, machineTexts: readonly string[] = []): string {
  const memo = userMemoOfWorkTravel(note, machineTexts);
  const { marked, before, after } = splitAtMarker(note ?? "");
  // 固定文があり、捨てるものも無ければ書いたまま（行の並びを変えない）。
  if (marked && memo === [before, after].filter(Boolean).join("\n")) return note!;
  return memo ? `${GENERATED_NOTE}\n${memo}` : GENERATED_NOTE;
}

export type TravelNoteChange = { mode: "replace" | "append"; text: string };

export type TravelNotePlan =
  | {
      ok: true;
      note: string;
      /** 旧データのメモ内の経路を移すときだけ入る。 */
      routeDetail?: string;
    }
  | { ok: false; error: "note_too_long" };

/**
 * 置き換え・追記の結果を決める。
 *
 * - 固定文の行があった移動は、置き換え・消去しても固定文を残す
 * - 旧データ（経路の全文がメモに入り、経路の詳細が空）を置き換え・消去するときは、経路を
 *   経路の詳細へ移して失わせない（再検索の下書きと同じ扱い）
 */
export function planTravelNote(
  current: { note: string | null; routeDetail: string | null },
  change: TravelNoteChange,
): TravelNotePlan {
  const previous = current.note ?? "";
  const text = normalize(change.text).trim();
  const { marked, before } = splitAtMarker(previous);

  let note: string;
  if (change.mode === "append") {
    const head = previous.trimEnd();
    note = head ? `${head}\n${text}` : text;
  } else {
    note = text;
  }
  if (marked && !splitAtMarker(note).marked) {
    note = note ? `${GENERATED_NOTE}\n${note}` : GENERATED_NOTE;
  }
  if (note.length > MAX_TRAVEL_NOTE_LENGTH) return { ok: false, error: "note_too_long" };

  const legacyRoute = change.mode === "replace" && !current.routeDetail && isYahooRouteText(before);
  return { ok: true, note, ...(legacyRoute ? { routeDetail: before } : {}) };
}
