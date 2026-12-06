import ActivityKit
import SwiftUI
import WidgetKit

/// 記録中のライブアクティビティ（#971）。項目名・経過時間・停止ボタンをロック画面と Dynamic Island に出す。
/// 経過時間は `Text(timerInterval:)` で端末が数えるため、サーバーから時間ごとに更新を送る必要は無い。
struct RecordingLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RecordingActivityAttributes.self) { context in
            RecordingActivityContent(state: context.state)
                .activityBackgroundTint(Color.black.opacity(0.35))
                .widgetURL(SharedConfig.deepLink(path: "/activity"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.state.title, systemImage: "record.circle")
                        .font(.headline)
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    StopButton()
                }
                DynamicIslandExpandedRegion(.bottom) {
                    ElapsedText(startedAt: context.state.startedAt)
                        .font(.system(size: 32, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                    if let transit = context.state.transit {
                        TransitSection(transit: transit)
                    }
                }
            } compactLeading: {
                Image(systemName: "record.circle").foregroundStyle(.red)
            } compactTrailing: {
                ElapsedText(startedAt: context.state.startedAt)
                    .monospacedDigit()
                    .frame(maxWidth: 52)
            } minimal: {
                Image(systemName: "record.circle").foregroundStyle(.red)
            }
            .widgetURL(SharedConfig.deepLink(path: "/activity"))
        }
        // Apple Watch のスマートスタックには小サイズの専用表示を出す（#1880）
        .supplementalActivityFamilies([.small])
    }
}

/// 表示先（iPhone のロック画面 / Apple Watch）で中身を切り替える
private struct RecordingActivityContent: View {
    @Environment(\.activityFamily) private var family
    let state: RecordingActivityAttributes.ContentState

    var body: some View {
        switch family {
        case .small:
            RecordingWatchView(state: state)
        default:
            RecordingLockScreenView(state: state)
        }
    }
}
