import Foundation

/// Apple Watchのアプリと文字盤の拡張が読む定数（issue #1881）。
/// iPhone側の `SharedConfig` と値を揃える（`ios/scripts/check-consistency.mjs` が照合する）。
enum WatchConfig {
    static let baseURL = URL(string: "https://dayspan.gucchii.com/")!
    static let appGroup = "group.com.gucchii.yoteiflow"

    /// iPhoneからのapplicationContextのキー。値が空文字ならログアウト（トークンを消す）
    static let tokenContextKey = "widgetToken"

    /// APIが受ける日付の範囲（今日の前後）。サーバーの `WIDGET_SCHEDULE_DATE_RANGE_DAYS` と揃える
    static let dateRangeDays = 7
}
