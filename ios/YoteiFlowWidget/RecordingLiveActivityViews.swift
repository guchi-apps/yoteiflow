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
        }
        .padding(.horizontal, 4)
    }
}

extension RecordingActivityAttributes.ContentState {
    /// 画像書き出し（ios/SnapshotTests・#1877）用の見本
    static var sample: Self {
        .init(title: "仕事", startedAtEpoch: Date().addingTimeInterval(-3600 - 25 * 60).timeIntervalSince1970)
    }
}
