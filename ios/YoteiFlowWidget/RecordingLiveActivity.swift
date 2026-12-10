import ActivityKit
import SwiftUI
import WidgetKit

/// 記録中のライブアクティビティ（#971）。項目名・経過時間・停止ボタンをロック画面と Dynamic Island に出す。
/// 経過時間は `Text(timerInterval:)` で端末が数えるため、サーバーから時間ごとに更新を送る必要は無い。
struct RecordingLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RecordingActivityAttributes.self) { context in
            // 描いた時点の時刻を渡す。内容が同じでも描き直しのたびに値が変わり、案内が選び直される（#1964）
            RecordingActivityContent(state: context.state, now: Date())
                .activityBackgroundTint(Color.black.opacity(0.35))
                .widgetURL(SharedConfig.deepLink(path: "/activity"))
        } dynamicIsland: { context in
            let now = Date()
            let guide = context.state.transitGuide(now: now)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    VStack(alignment: .leading, spacing: 2) {
                        Label(context.state.title, systemImage: "record.circle")
                            .font(.headline)
                            .lineLimit(1)
                        if guide != nil {
                            SmallElapsedText(startedAt: context.state.startedAt)
                        }
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    StopButton()
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if let guide {
                        TransitGuideView(guide: guide, now: now)
                    } else {
                        ElapsedText(startedAt: context.state.startedAt)
                            .font(.system(size: 32, weight: .semibold, design: .rounded))
                            .monospacedDigit()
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
    let now: Date

    var body: some View {
        switch family {
        case .small:
            RecordingWatchView(state: state, now: now)
        default:
            RecordingLockScreenView(state: state, now: now)
        }
    }
}
