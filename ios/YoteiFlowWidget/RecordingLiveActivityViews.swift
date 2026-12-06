import AppIntents
import SwiftUI

// 記録中のライブアクティビティの表示部分。ロック画面の表示は画像書き出し（ios/SnapshotTests・#1877）でも使うため、
// `ActivityConfiguration` を持つ RecordingLiveActivity.swift と分けてある。

/// 開始時刻から数え上げる経過時間。終わりを遠い未来にして、止まるまで進み続ける
struct ElapsedText: View {
    let startedAt: Date

    var body: some View {
        Text(timerInterval: startedAt...startedAt.addingTimeInterval(60 * 60 * 24), countsDown: false)
    }
}

struct StopButton: View {
    var body: some View {
        Button(intent: StopRecordingIntent()) {
            Label("停止", systemImage: "stop.fill")
                .font(.subheadline.weight(.semibold))
        }
        .tint(.red)
    }
}

/// 「あと◯分」。端末が数えるので、サーバーから時間ごとに更新を送る必要は無い
struct CountdownText: View {
    let target: Date
    let now: Date

    var body: some View {
        if target > now {
            Text(timerInterval: now...target, countsDown: true)
                .monospacedDigit()
        } else {
            Text("まもなく")
        }
    }
}

private func clock(_ date: Date) -> String {
    date.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(Locale(identifier: "ja_JP")))
}

/// 記録に紐づく移動の乗換案内（#1923）。乗車前は次の発車、乗車中は次に降りる駅と乗換先の発車・乗換時間。
/// どの区間にいるかは現在時刻から端末が決め、区間の境目（発車・到着）で表示を切り替える
struct TransitSection: View {
    let transit: RecordingActivityAttributes.ContentState.Transit
    /// Apple Watch の小サイズでは1項目だけにする
    var compact = false

    var body: some View {
        let boundaries = transit.rides.flatMap { [$0.departure, $0.arrival] }.filter { $0 > Date() }
        TimelineView(.explicit([Date()] + boundaries.sorted())) { context in
            content(now: context.date)
        }
    }

    @ViewBuilder
    private func content(now: Date) -> some View {
        switch TransitProgress.resolve(rides: transit.rides, now: now) {
        case .beforeBoarding(let ride):
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text("次の発車まで")
                    CountdownText(target: ride.departure, now: now).fontWeight(.semibold)
                }
                if !compact { Text("\(clock(ride.departure)) \(ride.from) 発") }
            }
            .font(.subheadline)
        case .riding(let ride, let next):
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text("次に降りる")
                    Text("\(ride.to) \(clock(ride.arrival))").fontWeight(.semibold)
                    if !compact { CountdownText(target: ride.arrival, now: now) }
                }
                if let next, !compact {
                    Text("乗換先 \(clock(next.departure)) 発・乗換\(TransitProgress.transferMinutes(from: ride, to: next))分")
                }
            }
            .font(.subheadline)
        case .finished, nil:
            EmptyView()
        }
    }
}

struct RecordingLockScreenView: View {
    let state: RecordingActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Label(state.title, systemImage: "record.circle")
                    .font(.headline)
                    .lineLimit(1)
                ElapsedText(startedAt: state.startedAt)
                    .font(.system(size: 34, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                if let transit = state.transit {
                    TransitSection(transit: transit)
                }
            }
            Spacer()
            StopButton()
        }
        .padding()
    }
}

/// Apple Watch のスマートスタック（小サイズ・#1880）。停止ボタンは誤タップを避けて置かない
struct RecordingWatchView: View {
    let state: RecordingActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Label(state.title, systemImage: "record.circle")
                .font(.headline)
                .lineLimit(1)
            ElapsedText(startedAt: state.startedAt)
                .font(.system(size: 28, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .minimumScaleFactor(0.6)
            if let transit = state.transit {
                TransitSection(transit: transit, compact: true)
            }
        }
        .padding(.horizontal, 4)
    }
}

extension RecordingActivityAttributes.ContentState {
    /// 画像書き出し（ios/SnapshotTests・#1877）用の見本
    static var sample: Self {
        .init(title: "仕事", startedAtEpoch: Date().addingTimeInterval(-3600 - 25 * 60).timeIntervalSince1970)
    }

    /// 乗換案内つき（#1923）
    static var transitSample: Self {
        let now = Date().timeIntervalSince1970
        return .init(
            title: "移動",
            startedAtEpoch: now - 31 * 60,
            transit: .init(rides: [
                .init(from: "草津", to: "京都", line: nil, dep: now - 20 * 60, arr: now + 8 * 60),
                .init(from: "京都", to: "高槻", line: nil, dep: now + 15 * 60, arr: now + 37 * 60),
            ]))
    }
}
