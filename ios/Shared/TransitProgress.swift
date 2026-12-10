import Foundation

/// 乗る区間と現在時刻から、ライブアクティビティに出す「次の発車／降車／乗換」を決める（#1923）。
///
/// サーバーは毎分は更新を送らないので、どの区間にいるかは端末が時刻から決める。純粋関数にして
/// ユニットテスト（ios/YoteiFlowTests）で確かめる。
enum TransitProgress: Equatable {
    /// まだ乗っていない。次の発車
    case beforeBoarding(Ride)
    /// 乗車中。次に降りる駅と、乗換があればその次の乗車（乗換時間は降車から次の発車まで）
    case riding(Ride, next: Ride?)
    /// 経路の最後まで終わった
    case finished

    typealias Ride = RecordingActivityAttributes.ContentState.Ride

    static func resolve(rides: [Ride], now: Date) -> TransitProgress? {
        let sorted = rides.sorted { $0.dep < $1.dep }
        guard !sorted.isEmpty else { return nil }
        let t = now.timeIntervalSince1970
        guard let index = sorted.firstIndex(where: { $0.arr > t }) else { return .finished }
        let ride = sorted[index]
        if t < ride.dep { return .beforeBoarding(ride) }
        let next = index + 1 < sorted.count ? sorted[index + 1] : nil
        return .riding(ride, next: next)
    }

    /// いま出す案内（#1964）。過ぎた発車は含めない
    struct Guide: Equatable {
        /// 次に起きること（発車・乗換駅への到着・目的駅への到着）の時刻
        var time: Date
        /// 「高槻市 発」「南茨木で乗換」「大日 着」
        var title: String
        /// 次に乗る電車の路線・番線
        var detail: String? = nil
        /// Apple Watch の小サイズに出す短い2行目
        var shortDetail: String? = nil
        /// その先の予定
        var footer: String? = nil
    }

    static func guide(rides: [Ride], now: Date, clock: (Date) -> String) -> Guide? {
        let sorted = rides.sorted { $0.dep < $1.dep }
        guard let last = sorted.last else { return nil }
        let arrival = "\(last.to) \(clock(last.arrival))着"

        switch resolve(rides: sorted, now: now) {
        case .beforeBoarding(let ride):
            let index = sorted.firstIndex(of: ride) ?? 0
            var footer = arrival
            if index + 1 < sorted.count {
                let next = sorted[index + 1]
                footer = "\(ride.to)で乗換 \(clock(next.departure))発 → \(arrival)"
            }
            return Guide(
                time: ride.departure,
                title: "\(ride.from) 発",
                detail: joined([ride.line, ride.platform]),
                shortDetail: ride.platform,
                footer: footer
            )
        case .riding(let ride, let next):
            guard let next else { return Guide(time: ride.arrival, title: "\(ride.to) 着") }
            // 降りる駅と乗る駅が違う（歩いて乗り換える）ときは、乗る駅も添える
            let from = next.from == ride.to ? "" : " \(next.from)"
            let departure = "\(clock(next.departure))発\(from)"
            return Guide(
                time: ride.arrival,
                title: "\(ride.to)で乗換",
                detail: joined(["\(departure) \(next.line ?? "")".trimmingCharacters(in: .whitespaces), next.platform]),
                shortDetail: joined([departure, next.platform]),
                footer: arrival
            )
        case .finished, nil:
            return nil
        }
    }

    /// `now` より後で最初の発車・到着。ここで表示が古くなる
    static func nextBoundary(rides: [Ride], after now: Date) -> Date? {
        rides.flatMap { [$0.departure, $0.arrival] }.filter { $0 > now }.min()
    }

    private static func joined(_ parts: [String?]) -> String? {
        let text = parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "・")
        return text.isEmpty ? nil : text
    }
}
