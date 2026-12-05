import { mergeWorkTravelNote } from "@/lib/travel-note";

/**
 * 勤務同期の移動の更新を、メモを失わずに書く（issue #1857）。
 *
 * メモは読んでから結合して書くため、その間に内部APIの追記が入ると古い内容で上書きしうる。
 * メモを送るときは読んだ時点の版（`updatedAt`）を条件にし、他の操作が先に書いていたら読み直す。
 */

export type TravelNoteState = {
  note: string | null;
  /** 移動が見つからなければ null。 */
  updatedAt: Date | null;
  machineTexts: readonly string[];
};

export async function writeWithMergedNote(gateway: {
  read: () => Promise<TravelNoteState>;
  /**
   * `note` が undefined ならメモは触らない。`expectedUpdatedAt` があれば版が同じときだけ書き、
   * 違えば何も書かず false を返す。
   */
  write: (note: string | undefined, expectedUpdatedAt: Date | undefined) => Promise<boolean>;
}): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { note, machineTexts, updatedAt } = await gateway.read();
    const merged = mergeWorkTravelNote(note, machineTexts);
    // 変わらないなら送らない（メモを送らなければ版の確認も要らない）。
    const changed = merged !== note;
    const written = await gateway.write(
      changed ? merged : undefined,
      changed ? (updatedAt ?? undefined) : undefined,
    );
    if (written) return;
  }
  // 控えは更新しないので、次の同期でやり直す。
  throw new Error("移動が別の操作で変更され続けたため、更新できませんでした。");
}
