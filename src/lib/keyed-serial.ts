/**
 * 同じキーの処理を、呼んだ順に1つずつ実行する。キーが違えば並行して走る。
 *
 * 「確かめてから作る」処理が並行すると、どちらも「まだ無い」と判定して2件作る。
 * 効くのは1プロセスの中だけで、本番がPM2のfork・1インスタンスである前提に乗っている
 * （`deploy/ecosystem.config.js`）。
 */
export function createKeyedSerial() {
  const tails = new Map<string, Promise<unknown>>();

  return function runSerially<T>(key: string, task: () => Promise<T>): Promise<T> {
    // 末尾は失敗を飲んだ形で持つため、前の処理が失敗しても次は走る。
    const result = (tails.get(key) ?? Promise.resolve()).then(task);
    const tail: Promise<void> = result
      .catch(() => {})
      .then(() => {
        // 後ろに誰も並んでいなければ消す。残すとキーの数だけ増え続ける。
        if (tails.get(key) === tail) tails.delete(key);
      });
    tails.set(key, tail);
    return result;
  };
}
