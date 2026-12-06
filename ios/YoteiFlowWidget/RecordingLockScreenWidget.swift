import AppIntents
import SwiftUI
import WidgetKit

/// ロック画面の活動記録ウィジェット（#1917）。
///
/// 記録していないときはYoteiFlowのアイコン、記録中は項目名と経過時間を出す。押すと、記録中はその場で止め、
/// 記録していないときは開始へ進む（`ToggleRecordingIntent`・コントロール #1281 と同じ処理）。
/// ロック画面は単色（vibrant）描画のため、色に頼らず記号と文字で状態を示す。
struct RecordingLockScreenWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: SharedConfig.recordingLockScreenKind, provider: RecordingLockScreenProvider()) { entry in
            RecordingLockScreenView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("活動記録")
        .description("記録していないときはアイコン、記録中は項目と経過時間を出し、押して開始・停止します。")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct RecordingLockScreenEntry: TimelineEntry {
    let date: Date
    let isRunning: Bool
    let title: String?
    let startedAtEpoch: Double?

    var startedAt: Date? { startedAtEpoch.map { Date(timeIntervalSince1970: $0) } }
}

struct RecordingLockScreenProvider: TimelineProvider {
    func placeholder(in context: Context) -> RecordingLockScreenEntry {
        .init(date: .now, isRunning: false, title: nil, startedAtEpoch: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (RecordingLockScreenEntry) -> Void) {
        if context.isPreview {
            completion(.init(date: .now, isRunning: true, title: "仕事", startedAtEpoch: Date().addingTimeInterval(-3600).timeIntervalSince1970))
            return
        }
        Task { completion(await fetch()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<RecordingLockScreenEntry>) -> Void) {
        Task {
            let entry = await fetch()
            // 経過時間はOSが数える。取り直しは、アプリの前面・背面の遷移と押したあとの reload が主で、
            // 他端末の開始・停止を拾うための定期更新は15分に1回
            completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(15 * 60))))
        }
    }

    /// 取れないとき（未ログイン・通信不達）は停止中として出す。押しても記録の画面・開始の選択か断りの文面に
    /// なるだけで、記録を止めることはない（コントロールと同じ）
    private func fetch() async -> RecordingLockScreenEntry {
        guard case .running(let running) = await LiveActivityClient.fetchRunning(), let running else {
            return .init(date: .now, isRunning: false, title: nil, startedAtEpoch: nil)
        }
        return .init(date: .now, isRunning: true, title: running.title, startedAtEpoch: running.startedAtEpoch)
    }
}

struct RecordingLockScreenView: View {
    let entry: RecordingLockScreenEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryInline: inline
        case .accessoryCircular: button { circular }
        default: button { rectangular }
        }
    }

    /// 押したときの intent。表示していた記録（開始時刻・項目名）を持たせ、止めるときの前提条件にする（#1288）
    private func button<Content: View>(@ViewBuilder _ label: () -> Content) -> some View {
        var intent = ToggleRecordingIntent(shownStartedAtEpoch: entry.startedAtEpoch, shownTitle: entry.title)
        // 記録中なら止める（false）、記録していなければ始める（true）
        intent.value = !entry.isRunning
        return Button(intent: intent, label: label).buttonStyle(.plain)
    }

    /// インラインは1行で、押しても開くだけ（ボタンにしない）
    @ViewBuilder private var inline: some View {
        if entry.isRunning, let startedAt = entry.startedAt {
            Label {
                Text("\(entry.title ?? "活動記録") ") + Text(timerInterval: startedAt...startedAt.addingTimeInterval(60 * 60 * 24), countsDown: false)
            } icon: {
                Image(systemName: "record.circle")
            }
        } else {
            Label("記録していません", systemImage: "record.circle")
        }
    }

    @ViewBuilder private var circular: some View {
        ZStack {
            AccessoryWidgetBackground()
            if entry.isRunning, let startedAt = entry.startedAt {
                VStack(spacing: 0) {
                    Image(systemName: "stop.fill").font(.caption2)
                    Text(timerInterval: startedAt...startedAt.addingTimeInterval(60 * 60 * 24), countsDown: false)
                        .font(.system(size: 11, weight: .semibold))
                        .monospacedDigit()
                        .minimumScaleFactor(0.5)
                        .multilineTextAlignment(.center)
                }
                .padding(2)
            } else {
                // YoteiFlowのアイコンの代わりに、ロック画面で単色でも読める記録の記号を出す
                Image(systemName: "record.circle").font(.title2)
            }
        }
    }

    @ViewBuilder private var rectangular: some View {
        if entry.isRunning, let startedAt = entry.startedAt {
            VStack(alignment: .leading, spacing: 1) {
                Label(entry.title ?? "活動記録", systemImage: "record.circle")
                    .font(.headline)
                    .lineLimit(1)
                Text(timerInterval: startedAt...startedAt.addingTimeInterval(60 * 60 * 24), countsDown: false)
                    .font(.system(size: 20, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                Label("押して停止", systemImage: "stop.fill").font(.caption2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            VStack(alignment: .leading, spacing: 1) {
                Label("YoteiFlow", systemImage: "record.circle").font(.headline)
                Text("記録していません").font(.caption)
                Label("押して開始", systemImage: "play.fill").font(.caption2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
