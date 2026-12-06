import SwiftUI
import WidgetKit

/// 文字盤のコンプリケーション（issue #1881）。日付・曜日を出し、タップするとWatchアプリ（1日ごとの予定）が開く。
/// 文字盤の色に合わせて単色で描かれることがあるため、色に頼らず文字と大きさで読めるようにする。
struct DateEntry: TimelineEntry {
    let date: Date
    let timeZone: TimeZone
    /// これから始まる予定（時刻あり）。横長にだけ出す。取得できなかったときは空
    let upcoming: [Upcoming]
    /// トークン未配布・失効で予定を出せない（日付・曜日は出す）
    let needsLogin: Bool

    struct Upcoming {
        let start: Date
        let title: String
    }
}

struct DateProvider: TimelineProvider {
    func placeholder(in context: Context) -> DateEntry {
        DateEntry(date: .now, timeZone: .current, upcoming: [.init(start: .now.addingTimeInterval(3600), title: "予定")], needsLogin: false)
    }

    func getSnapshot(in context: Context, completion: @escaping (DateEntry) -> Void) {
        completion(placeholder(in: context))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<DateEntry>) -> Void) {
        Task {
            let now = Date.now
            let state = await WatchScheduleAPI.fetch(offset: 0, now: now)
            let zone = WatchScheduleAPI.lastTimeZone
            var starts: [(start: Date, end: Date, title: String)] = []
            var needsLogin = false
            switch state {
            case .ready(let schedule, _):
                starts = schedule.items.compactMap { item in
                    guard !item.allDay, let start = WatchFormat.parse(item.start), let end = WatchFormat.parse(item.end) else { return nil }
                    return (start, end, item.title)
                }
            case .noToken, .unauthorized:
                needsLogin = true
            case .failed:
                break
            }

            // いまと、予定が終わる時刻ごとに表示を切り替える（取り直さずに「次の予定」を進める）。日が替わる時刻で打ち切る
            let midnight = WatchFormat.nextMidnight(after: now, timeZone: zone)
            let boundaries = starts.map(\.end).filter { $0 > now && $0 < midnight }
            let dates = [now] + Array(Set(boundaries).sorted().prefix(12))
            let entries = dates.map { date in
                DateEntry(
                    date: date,
                    timeZone: zone,
                    upcoming: starts.filter { $0.end > date }.sorted { $0.start < $1.start }.prefix(2).map { .init(start: $0.start, title: $0.title) },
                    needsLogin: needsLogin
                )
            }
            // 更新には予算があるため15分を目安にする。日付が替わる時刻より後には持ち越さない
            let reload = min(now.addingTimeInterval(15 * 60), midnight.addingTimeInterval(60))
            completion(Timeline(entries: entries, policy: .after(reload)))
        }
    }
}

struct DateComplicationView: View {
    @Environment(\.widgetFamily) private var family
    let entry: DateEntry

    private var parts: (day: String, weekday: String) { WatchFormat.dayAndWeekday(entry.date, timeZone: entry.timeZone) }

    var body: some View {
        switch family {
        case .accessoryCorner:
            // 角に日付の数字、曲線に曜日だけ（月は出さない）
            Text(parts.day)
                .font(.system(size: 28, weight: .semibold, design: .rounded))
                .widgetCurvesContent()
                .widgetLabel("\(parts.weekday)曜日")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text("\(parts.day)日（\(parts.weekday)）").font(.headline).widgetAccentable()
                if entry.needsLogin {
                    Text("iPhoneでログイン").font(.caption2)
                } else if entry.upcoming.isEmpty {
                    Text("これからの予定なし").font(.caption2)
                } else {
                    ForEach(Array(entry.upcoming.enumerated()), id: \.offset) { _, item in
                        Text("\(WatchFormat.clock(item.start, timeZone: entry.timeZone)) \(item.title)").font(.caption2).lineLimit(1)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        default:
            // 丸型: 曜日（小）＋日付（大）
            VStack(spacing: 0) {
                Text(parts.weekday).font(.system(size: 13, weight: .medium)).widgetAccentable()
                Text(parts.day).font(.system(size: 26, weight: .semibold, design: .rounded))
            }
        }
    }
}

struct DateComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "YoteiFlowWatchDate", provider: DateProvider()) { entry in
            DateComplicationView(entry: entry).containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("日付と予定")
        .description("日付・曜日と次の予定を出します。タップで1日ごとの予定を見られます。")
        .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular])
    }
}

@main
struct YoteiFlowWatchWidgetBundle: WidgetBundle {
    var body: some Widget { DateComplication() }
}
