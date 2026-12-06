import SwiftUI
import WidgetKit

struct TodayProvider: TimelineProvider {
    func placeholder(in context: Context) -> TodayEntry { TodayEntry.sample }

    func getSnapshot(in context: Context, completion: @escaping (TodayEntry) -> Void) {
        if context.isPreview {
            completion(TodayEntry.sample)
            return
        }
        Task {
            let (schedule, tasks) = await load()
            completion(entry(at: .now, schedule: schedule, tasks: tasks))
        }
    }

    /// 取り直しの間隔は面ごとのウィジェットと同じ（WidgetTimeline）。予定が終わるごとに、
    /// 取り直さずに「次の予定」を切り替えるエントリも置く（issue #1255）
    func getTimeline(in context: Context, completion: @escaping (Timeline<TodayEntry>) -> Void) {
        Task {
            let (schedule, tasks) = await load()
            let now = Date.now
            let timeZone = schedule.state.payload?.timeZone ?? tasks.state.payload?.timeZone
            let dates = WidgetTimeline.entryDates(
                now: now,
                boundaries: schedule.state.payload?.boundaries ?? [],
                timeZone: timeZone
            )
            let reload = WidgetTimeline.reloadDate(now: now, failed: schedule.failed || tasks.failed, timeZone: timeZone)
            completion(Timeline(
                entries: dates.map { entry(at: $0, schedule: schedule, tasks: tasks) },
                policy: .after(reload)
            ))
        }
    }

    private func load() async -> (WidgetFetchResult<SchedulePayload>, WidgetFetchResult<TasksPayload>) {
        async let schedule = WidgetAPI.fetch("schedule", as: SchedulePayload.self)
        async let tasks = WidgetAPI.fetch("tasks", as: TasksPayload.self)
        return await (schedule, tasks)
    }

    private func entry(
        at date: Date,
        schedule: WidgetFetchResult<SchedulePayload>,
        tasks: WidgetFetchResult<TasksPayload>
    ) -> TodayEntry {
        let staleAt = [schedule.staleAt, tasks.staleAt].compactMap { $0 }.min()
        return TodayEntry(date: date, schedule: schedule.state.at(date), tasks: tasks.state.at(date), staleAt: staleAt)
    }
}

/// ウィジェットの枠に置く本体。サイズ・背景・タップ先だけを足し、表示は `TodayWidgetView` に任せる
struct TodayWidgetRoot: View {
    let entry: TodayEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        TodayWidgetView(entry: entry, family: family)
            .widgetURL(SharedConfig.deepLink(path: "/calendar"))
            .containerBackground(.fill.tertiary, for: .widget)
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "YoteiFlowToday", provider: TodayProvider()) { entry in
            TodayWidgetRoot(entry: entry)
        }
        .configurationDisplayName("今日の予定とタスク")
        .description("今日の予定と、期限切れ・今日のタスクを1つの枠に出します。")
        .supportedFamilies([
            .systemSmall, .systemMedium, .systemLarge,
            .accessoryRectangular, .accessoryCircular, .accessoryInline,
        ])
    }
}
