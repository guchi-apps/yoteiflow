import Foundation

/// 起動時・前面に戻ったときに、サーバーの記録中と手元のアクティビティを突き合わせる判定（#971）。
///
/// push-to-start で作られたアクティビティがすでに出ているのに、起動時にもう一度 request すると
/// 同じ記録のアクティビティが2つになる。純粋関数にして読みやすくしている。
enum LiveActivityReconcile {
    struct Running: Equatable {
        var title: String
        var startedAtEpoch: Double
        /// 記録に紐づく移動の乗る区間（#1929）
        var transit: RecordingActivityAttributes.ContentState.Transit? = nil
        /// サーバーが経路を読めたか（#1933）。true で `transit` が nil なら「経路なし」が確定している。
        /// 手元の表示の側では使わない
        var transitKnown: Bool = false
    }

    enum Action: Equatable {
        /// 手元に1つも無いので、記録中を表示する
        case request(Running)
        /// 食い違う（終わった記録・別の記録）手元のアクティビティを終わらせる（インデックスは `existing` の位置）
        case end(index: Int)
        /// 手元の内容をサーバーの記録に合わせる
        case update(index: Int, Running)
    }

    static func decide(running: Running?, existing: [Running]) -> [Action] {
        guard let running else {
            return existing.indices.map { .end(index: $0) }
        }
        if existing.isEmpty { return [.request(running)] }

        var actions: [Action] = []
        var keptOne = false
        for (index, item) in existing.enumerated() {
            if !keptOne {
                keptOne = true
                if needsUpdate(item, to: running) { actions.append(.update(index: index, running)) }
            } else {
                // 同じ記録のアクティビティが複数あっても、残すのは1つだけ
                actions.append(.end(index: index))
            }
        }
        return actions
    }

    /// 同じ記録なら、経路が表示と違うときだけ合わせる。サーバーが経路なしと確定した（紐づけを外した等）
    /// ときは表示中の乗換案内を消し、読めなかった回（`transitKnown` が false）は消さない
    private static func needsUpdate(_ item: Running, to running: Running) -> Bool {
        if item.title != running.title || item.startedAtEpoch != running.startedAtEpoch { return true }
        guard running.transit != nil || running.transitKnown else { return false }
        return item.transit != running.transit
    }
}
