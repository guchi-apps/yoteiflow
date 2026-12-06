import SwiftUI

/// 1日ごとの予定。‹ › かデジタルクラウンで前日・翌日へ送る（今日の前後7日まで）。
struct ScheduleDayView: View {
    @State private var offset = 0
    @State private var crown = 0.0
    @State private var state: WatchScheduleState?

    private var range: ClosedRange<Int> { -WatchConfig.dateRangeDays...WatchConfig.dateRangeDays }

    var body: some View {
        VStack(spacing: 4) {
            header
            content
        }
        .padding(.horizontal, 4)
        .focusable()
        .digitalCrownRotation($crown, from: Double(range.lowerBound), through: Double(range.upperBound), by: 1, sensitivity: .low, isContinuous: false)
        .onChange(of: crown) { _, value in offset = Int(value.rounded()) }
        .task(id: offset) { await load() }
        .onReceive(NotificationCenter.default.publisher(for: .watchTokenChanged)) { _ in Task { await load() } }
    }

    private var timeZone: TimeZone {
        if case .ready(let schedule, _) = state { return TimeZone(identifier: schedule.timeZone) ?? .current }
        return WatchScheduleAPI.lastTimeZone
    }

    private var header: some View {
        let day = Calendar.current.date(byAdding: .day, value: offset, to: .now) ?? .now
        let parts = WatchFormat.dayAndWeekday(day, timeZone: timeZone)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let month = calendar.component(.month, from: day)
        return HStack {
            Button { offset = max(range.lowerBound, offset - 1); crown = Double(offset) } label: { Image(systemName: "chevron.left") }
                .disabled(offset <= range.lowerBound)
            Spacer()
            Text("\(month)/\(parts.day)（\(parts.weekday)）").font(.headline)
            Spacer()
            Button { offset = min(range.upperBound, offset + 1); crown = Double(offset) } label: { Image(systemName: "chevron.right") }
                .disabled(offset >= range.upperBound)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var content: some View {
        switch state {
        case nil:
            ProgressView().frame(maxHeight: .infinity)
        case .noToken:
            message("iPhoneのYoteiFlowでログインすると表示されます")
        case .unauthorized:
            message("iPhoneのYoteiFlowで再ログインしてください")
        case .failed:
            message("予定を取得できませんでした")
        case .ready(let schedule, let staleAt):
            if let reason = schedule.unavailable {
                message(reason == "google_not_connected" ? "Googleカレンダーが未接続です" : "予定を取得できませんでした")
            } else {
                list(schedule, staleAt: staleAt)
            }
        }
    }

    private func list(_ schedule: WatchSchedule, staleAt: Date?) -> some View {
        let zone = TimeZone(identifier: schedule.timeZone) ?? .current
        // 先頭に終日、あとは時刻順（サーバーが並べて返す）
        return ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                if schedule.items.isEmpty {
                    Text("予定はありません").foregroundStyle(.secondary)
                }
                ForEach(Array(schedule.items.enumerated()), id: \.offset) { _, item in
                    VStack(alignment: .leading, spacing: 0) {
                        Text(item.allDay ? "終日" : "\(WatchFormat.clock(item.start, timeZone: zone))–\(WatchFormat.clock(item.end, timeZone: zone))")
                            .font(.caption2).foregroundStyle(.secondary)
                        Text(item.title).font(.footnote).strikethrough(item.outcome != nil)
                    }
                    .opacity(item.past ? 0.6 : 1)
                }
                if let staleAt {
                    Text("\(WatchFormat.clock(staleAt, timeZone: zone)) 時点").font(.caption2).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func message(_ text: String) -> some View {
        Text(text).font(.footnote).multilineTextAlignment(.center).foregroundStyle(.secondary).frame(maxHeight: .infinity)
    }

    private func load() async {
        state = nil
        state = await WatchScheduleAPI.fetch(offset: offset)
    }
}
