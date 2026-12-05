import { planTravelNote, type TravelNoteChange } from "@/lib/travel-note";

/**
 * `PATCH /api/internal/travels/[travelId]`（移動のメモだけを書き換える・issue #1853）の中身。
 * DBとGoogleは差し込みにする（テストでメモリ上の実装を使う）。
 */

export type TravelNoteParseResult =
  | { ok: true; change: TravelNoteChange }
  | { ok: false; error: "invalid_request" | "unsupported_field"; message: string };

/** 本文は `note`（置き換え・空文字で消去）か `appendNote`（追記）のどちらか一方。 */
export function parseTravelNotePatch(raw: unknown): TravelNoteParseResult {
  const invalid = (message: string) => ({ ok: false as const, error: "invalid_request" as const, message });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid("body must be an object");
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (key !== "note" && key !== "appendNote") {
      return { ok: false, error: "unsupported_field", message: `unsupported field: ${key}` };
    }
  }
  const replace = body.note !== undefined;
  const append = body.appendNote !== undefined;
  if (replace === append) return invalid("specify exactly one of note or appendNote");

  const text = replace ? body.note : body.appendNote;
  if (typeof text !== "string") return invalid(`${replace ? "note" : "appendNote"} must be a string`);
  if (append && !text.trim()) return invalid("appendNote must not be empty");
  return { ok: true, change: { mode: replace ? "replace" : "append", text } };
}

export type NotePlanRow = {
  id: string;
  note: string | null;
  routeDetail: string | null;
  updatedAt: Date;
  googleEventId: string | null;
  googleCalendarId: string | null;
};

export type TravelNoteExport = { status: "exported" | "skipped" | "failed"; reason?: string; message?: string };

export interface TravelNoteGateway<Row extends NotePlanRow> {
  load(travelId: string): Promise<Row | null>;
  /** `updatedAt` が読んだときのままなら書いて新しい行を返す。他の操作が先に書いていたら null。 */
  save(row: Row, data: { note: string | null; routeDetail?: string }): Promise<Row | null>;
  /** 書き出し済みの移動の予定を、同じカレンダーのまま書き直す。 */
  export(row: Row): Promise<TravelNoteExport>;
}

export type TravelNoteOutcome =
  | { kind: "ok"; id: string; note: string; previousNote: string; googleExport: TravelNoteExport }
  | { kind: "not_found" }
  | { kind: "too_long" }
  | { kind: "conflict" };

/** 読む → 結合 → 版が同じなら書く。同時の追記で片方が消えないよう、競合したら読み直す。 */
export async function runTravelNoteUpdate<Row extends NotePlanRow>(
  gateway: TravelNoteGateway<Row>,
  travelId: string,
  change: TravelNoteChange,
): Promise<TravelNoteOutcome> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await gateway.load(travelId);
    if (!row) return { kind: "not_found" };

    const plan = planTravelNote(row, change);
    if (!plan.ok) return { kind: "too_long" };

    const saved = await gateway.save(row, {
      note: plan.note || null,
      ...(plan.routeDetail !== undefined ? { routeDetail: plan.routeDetail } : {}),
    });
    if (!saved) continue;

    const googleExport: TravelNoteExport = saved.googleEventId
      ? await gateway.export(saved)
      : { status: "skipped", reason: "not_exported" };
    return { kind: "ok", id: saved.id, note: plan.note, previousNote: row.note ?? "", googleExport };
  }
  return { kind: "conflict" };
}
