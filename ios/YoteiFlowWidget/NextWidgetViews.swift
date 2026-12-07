import SwiftUI
import WidgetKit

// 「次の予定」の面（予定と移動・タスク・ゴミ出しと勤務先・docs/spec.md §28）。小 2×2 と中 2×4。
// 予定と移動は枠の高さに入るだけ並べる（FittedRowList）。ゴミ出し・勤務先は朝8時までは今日、以降は明日の分で、
// あれば下部に1行（入らなければ2行）。
// 取得元ごとの状態（status）で「0件」と「取れなかった・未接続」を描き分ける。

struct NextWidgetView: View {
    let entry: SurfaceEntry<NextPayload>
    @Environment(\.widgetFamily) private var family

    var body: some View {
        content
            .modifier(StaleNote(staleAt: entry.staleAt))
            .widgetURL(SharedConfig.deepLink(path: "/calendar"))
            .containerBackground(.fill.tertiary, for: .widget)
    }

    @ViewBuilder private var content: some View {
        switch entry.state {
        case .ready(let payload): ready(payload)
        case .noToken: note("YoteiFlowアプリを開いてログインすると表示されます")
        case .unauthorized: note("トークンが無効です。アプリを開き直してください")
        case .failed: note("取得できませんでした")
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.caption).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    @ViewBuilder private func ready(_ payload: NextPayload) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            if family == .systemMedium {
                HStack(alignment: .top, spacing: 12) {
                    eventsColumn(payload)
                    tasksColumn(payload)
                }
            } else {
                eventsColumn(payload)
                tasksSummary(payload)
            }
            tomorrowLine(payload)
        }
    }

    // MARK: 予定

    @ViewBuilder private func eventsColumn(_ payload: NextPayload) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            header("次の予定", trailing: nil)
            if payload.status.events == "not_connected" {
                note("設定でGoogleカレンダーを接続すると出ます")
            } else if payload.status.events == "failed" {
                note("予定を取得できませんでした")
            } else if payload.events.isEmpty {
                note("これからの予定はありません")
            } else {
                FittedRowList(count: payload.events.count, total: payload.events.count) { index in
                    eventRow(payload.events[index], payload)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func eventRow(_ event: NextPayload.Event, _ payload: NextPayload) -> some View {
        HStack(spacing: 6) {
            Text(whenText(event, payload))
                .font(.caption.monospacedDigit().bold())
                .foregroundStyle(.tint)
                .lineLimit(1)
                .fixedSize()
            Text(event.title).font(.caption).lineLimit(1)
        }
    }

    /// 今日は時刻だけ、明日は「明日」を添える。終日は「終日」
    private func whenText(_ event: NextPayload.Event, _ payload: NextPayload) -> String {
        let time = event.allDay ? "終日" : ISODate.clock(event.start, timeZone: payload.timeZone)
        return event.date == payload.date ? time : "明日 \(time)"
    }

    // MARK: タスク

    @ViewBuilder private func tasksColumn(_ payload: NextPayload) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            header("タスク", trailing: payload.status.tasks == "ok" ? "\(payload.tasks.count)件" : nil)
            if payload.status.tasks == "not_connected" {
                note("設定でNotionを接続すると出ます")
            } else if payload.status.tasks == "failed" {
                note("タスクを取得できませんでした")
            } else if payload.tasks.isEmpty {
                note("今日までのタスクはありません")
            } else {
                FittedRowList(count: payload.tasks.count, total: payload.tasks.count) { index in
                    taskRow(payload.tasks[index])
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func taskRow(_ task: NextPayload.TaskRow) -> some View {
        HStack(spacing: 4) {
            Image(systemName: "circle").font(.system(size: 8)).foregroundStyle(task.bucket == "overdue" ? Color.red : .secondary)
            Text(task.title).font(.caption).lineLimit(1)
        }
    }

    /// 小サイズは1行で件数と先頭の1件だけ
    @ViewBuilder private func tasksSummary(_ payload: NextPayload) -> some View {
        if payload.status.tasks == "ok", let first = payload.tasks.first {
            HStack(spacing: 4) {
                Image(systemName: "circle").font(.system(size: 8)).foregroundStyle(first.bucket == "overdue" ? Color.red : .secondary)
                Text(first.title).font(.caption).lineLimit(1)
                Spacer(minLength: 2)
                if payload.tasks.count > 1 {
                    Text("+\(payload.tasks.count - 1)").font(.caption2).foregroundStyle(.secondary)
                }
            }
        }
    }

    // MARK: ゴミ出し・勤務先

    /// 対象日（`infoDay`）にゴミ出し・勤務先があれば下部に1行。無ければ行ごと出さない。
    /// ゴミと勤務先が1行に入らない（小サイズ）ときは2行に分け、勤務先が「…」で切れて消えないようにする（issue #1907）
    @ViewBuilder private func tomorrowLine(_ payload: NextPayload) -> some View {
        let parts = tomorrowParts(payload)
        if !parts.isEmpty {
            Divider()
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 4) {
                    tomorrowLabel(payload)
                    Text(parts.joined(separator: " ｜ ")).font(.caption2).lineLimit(1)
                }
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    tomorrowLabel(payload)
                    VStack(alignment: .leading, spacing: 1) {
                        ForEach(parts, id: \.self) { part in
                            Text(part).font(.caption2).lineLimit(1)
                        }
                    }
                }
            }
        }
    }

    private func tomorrowLabel(_ payload: NextPayload) -> some View {
        let label = payload.infoDay == "today" ? "今日" : "明日"
        return Text(label).font(.caption2.bold()).foregroundStyle(.secondary)
    }

    private func tomorrowParts(_ payload: NextPayload) -> [String] {
        var parts: [String] = []
        if !payload.garbage.isEmpty { parts.append("🗑 " + payload.garbage.joined(separator: "・")) }
        if let work = payload.work, !work.isEmpty { parts.append(work) }
        return parts
    }

    private func header(_ title: String, trailing: String?) -> some View {
        HStack {
            Text(title).font(.caption.bold()).foregroundStyle(.secondary)
            Spacer()
            if let trailing { Text(trailing).font(.caption.bold()) }
        }
    }
}
