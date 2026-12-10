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

extension RecordingActivityAttributes.ContentState {
    /// 記録に紐づく移動のいまの案内（#1923・#1964）。経路が無い・到着後は nil で、従来の表示になる。
    /// ライブアクティビティは端末の時刻指定（`TimelineView`）では描き直されないため、描いた時点の
    /// 時刻で選ぶ。切り替えはサーバーの更新と `staleDate` が起こす
    func transitGuide(now: Date) -> TransitProgress.Guide? {
        transit.flatMap { TransitProgress.guide(rides: $0.rides, now: now, clock: clock) }
    }
}

/// 項目名の横に添える経過時間。タイマーの文字は幅いっぱいに広がるため幅を決める
struct SmallElapsedText: View {
    let startedAt: Date

    var body: some View {
        ElapsedText(startedAt: startedAt)
            .font(.subheadline)
            .monospacedDigit()
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .frame(width: 72, alignment: .leading)
    }
}

/// 次の発車・乗換・到着
struct TransitGuideView: View {
    let guide: TransitProgress.Guide
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(clock(guide.time))
                    .font(.title2.weight(.bold))
                    .monospacedDigit()
                Text(guide.title)
                    .font(.headline)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Spacer(minLength: 4)
                Text("あと")
                    .font(.subheadline)
                CountdownText(target: guide.time, now: now)
                    .font(.subheadline)
                    .multilineTextAlignment(.trailing)
                    .frame(width: 54, alignment: .trailing)
            }
            if let detail = guide.detail {
                Text(detail)
                    .font(.subheadline)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            if let footer = guide.footer {
                Text(footer)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
        }
    }
}

struct RecordingLockScreenView: View {
    let state: RecordingActivityAttributes.ContentState
    var now = Date()

    var body: some View {
        if let guide = state.transitGuide(now: now) {
            // 経路があるときは経過時間を小さくして、案内の場所を空ける
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Label(state.title, systemImage: "record.circle")
                        .font(.headline)
                        .lineLimit(1)
                    SmallElapsedText(startedAt: state.startedAt)
                    Spacer(minLength: 0)
                    StopButton()
                }
                Divider()
                TransitGuideView(guide: guide, now: now)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        } else {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Label(state.title, systemImage: "record.circle")
                        .font(.headline)
                        .lineLimit(1)
                    ElapsedText(startedAt: state.startedAt)
                        .font(.system(size: 34, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                }
                Spacer()
                StopButton()
            }
            .padding()
        }
    }
}

/// Apple Watch のスマートスタック（小サイズ・#1880）。停止ボタンは誤タップを避けて置かない
struct RecordingWatchView: View {
    let state: RecordingActivityAttributes.ContentState
    var now = Date()

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let guide = state.transitGuide(now: now) {
                HStack(spacing: 4) {
                    Label(state.title, systemImage: "record.circle")
                        .font(.footnote.weight(.semibold))
                        .lineLimit(1)
                    SmallElapsedText(startedAt: state.startedAt)
                }
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(clock(guide.time))
                        .font(.headline)
                        .monospacedDigit()
                    Text(guide.title)
                        .font(.footnote.weight(.semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
                if let detail = guide.shortDetail {
                    Text(detail)
                        .font(.footnote)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
            } else {
                Label(state.title, systemImage: "record.circle")
                    .font(.headline)
                    .lineLimit(1)
                ElapsedText(startedAt: state.startedAt)
                    .font(.system(size: 28, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                    .minimumScaleFactor(0.6)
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
