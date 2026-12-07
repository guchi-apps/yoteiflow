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

    /// 降車から次の発車までの分数（切り上げない・分未満は切り捨て）
    static func transferMinutes(from ride: Ride, to next: Ride) -> Int {
        max(0, Int((next.dep - ride.arr) / 60))
    }
}
