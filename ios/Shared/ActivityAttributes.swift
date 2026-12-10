import ActivityKit
import Foundation

/// 記録中のライブアクティビティ（#971）。アプリとウィジェット拡張の両方が使う。
///
/// 型名はサーバーの `LIVE_ACTIVITY_ATTRIBUTES_TYPE`（src/lib/live-activity/payload.ts）と揃える
/// （push-to-start で OS がこの型名でアクティビティを作る）。
struct RecordingActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        /// 記録中の項目名
        var title: String
        /// 開始時刻（Unix秒）。ActivityKit は既定の JSONDecoder で復号するため、Date ではなく
        /// 数値で持つ（サーバーが ISO 文字列を送ると復号に失敗して更新が無視される）
        var startedAtEpoch: Double
        /// 記録に紐づく移動の乗る区間（乗換案内の経路があるときだけ・#1923）。サーバーが送る。
        /// 無いときは従来の表示（項目名と経過時間）のまま
        var transit: Transit? = nil

        var startedAt: Date { Date(timeIntervalSince1970: startedAtEpoch) }
    }
}

extension RecordingActivityAttributes.ContentState {
    /// 乗る区間の並び。時刻は Unix 秒（サーバーの src/lib/live-activity/transit.ts と揃える）
    struct Transit: Codable, Hashable {
        var rides: [Ride]
    }

    struct Ride: Codable, Hashable {
        var from: String
        var to: String
        var line: String?
        var dep: Double
        var arr: Double
        /// 乗車駅の番線（経路に書かれているときだけ・#1964）
        var platform: String? = nil

        var departure: Date { Date(timeIntervalSince1970: dep) }
        var arrival: Date { Date(timeIntervalSince1970: arr) }
    }
}
