import Foundation

// `/api/widget/*` の応答（`src/types/widget.ts`・`src/types/activity.ts`）。
// 新しい項目はサーバー側で足されても読めるよう、必須でないものは Optional にしている。

struct ActivityPayload: WidgetPayload {
    struct Running: Decodable {
        let title: String
        let startedAt: String
    }
    struct Totals: Decodable {
        struct Item: Decodable {
            let title: String
            let minutes: Int
        }
        struct Last: Decodable {
            let title: String
            let endedAt: String
        }
        let totalMinutes: Int
        let items: [Item]
        let last: Last?
    }

    let timeZone: String
    let running: Running?
    let today: Totals?
    let todayUnavailable: String?
}

struct SchedulePayload: WidgetPayload {
    struct Item: Decodable {
        let kind: String
        let title: String
        let allDay: Bool
        let start: String?
        let end: String?
        let detail: String?
        let outcome: String?
        /// 取得時点でサーバーが決めた値。先の時刻のエントリでは `SchedulePayload.at(_:)` が付け直す
        var past: Bool
        // 移動のときだけ入る。古い応答には無いため Optional
        var mode: String? = nil
        var origin: String? = nil
        var destination: String? = nil
    }

    let timeZone: String
    let items: [Item]
    let unavailable: String?
}

struct TasksPayload: WidgetPayload {
    struct Item: Decodable {
        let title: String
        let bucket: String
        let dueLabel: String
        let priority: String?
    }

    let timeZone: String
    let overdueCount: Int
    let todayCount: Int
    let total: Int
    let items: [Item]
    let unavailable: String?
}

struct ShoppingPayload: WidgetPayload {
    struct Item: Decodable {
        let name: String
        let category: String?
        let priority: String?
    }

    let timeZone: String
    let remaining: Int
    let items: [Item]
    let unavailable: String?
}

/// `/api/widget/next`（`WidgetNextPayload`）。取得元ごとの状態を持ち、「0件」と「取れなかった」を描き分ける
struct NextPayload: WidgetPayload {
    struct Event: Decodable {
        let title: String
        let allDay: Bool
        /// 開始日（YYYY-MM-DD・設定タイムゾーン）
        let date: String
        let start: String?
        let end: String?
        let detail: String?
    }
    struct TaskRow: Decodable {
        let title: String
        let bucket: String
        let dueLabel: String
        let priority: String?
    }
    struct Status: Decodable {
        let events: String
        let tasks: String
        let garbage: String
        let work: String
    }

    let timeZone: String
    let date: String
    let tomorrow: String
    let events: [Event]
    let tasks: [TaskRow]
    let garbage: [String]
    let work: String?
    let status: Status
}

extension NextPayload {
    /// 予定が終わるごとに「次の予定」が変わる
    var boundaries: [Date] { events.compactMap { ISODate.parse($0.end) } }

    /// `date` の時点で終わっている予定を外す（取り直さずに先の時刻のエントリを作る・issue #1255）。
    /// 規則はサーバーの `pickNextEvents()`（src/services/widget/next-pick.ts）と同じ
    func at(_ date: Date) -> NextPayload {
        let remaining = events.filter { event in
            if event.allDay { return true }
            guard let end = ISODate.parse(event.end) else { return true }
            return end > date
        }
        return NextPayload(timeZone: timeZone, date: self.date, tomorrow: tomorrow, events: remaining,
                           tasks: tasks, garbage: garbage, work: work, status: status)
    }
}

extension SchedulePayload {
    /// 予定が終わるごとに「済んだ」へ移り、次の予定が変わる
    var boundaries: [Date] { items.compactMap { ISODate.parse($0.end) } }

    /// `date` の時点で済んだかどうかを付け直して並べ直す（issue #1255）。規則はサーバーの
    /// `orderScheduleItems()`（src/services/widget/schedule-order.ts）と同じ: 終わりが `date` 以前なら済み、
    /// 並びは済んだかどうかによらず時間順（終日を先頭に、あとは時刻順・issue #1325）。
    func at(_ date: Date) -> SchedulePayload {
        let shifted = items.map { item -> Item in
            var item = item
            if let end = ISODate.parse(item.end) { item.past = end <= date } else { item.past = false }
            return item
        }
        let ordered = shifted.sorted { a, b in
            if a.allDay != b.allDay { return a.allDay }
            if let sa = a.start, let sb = b.start, sa != sb { return sa < sb }
            return a.title.compare(b.title, locale: Locale(identifier: "ja")) == .orderedAscending
        }
        return SchedulePayload(timeZone: timeZone, items: ordered, unavailable: unavailable)
    }

    /// これからの予定の添字。枠に入りきらないときはこれだけを出す（issue #1325）
    var upcomingIndices: [Int] { items.indices.filter { !items[$0].past } }
}

enum ISODate {
    private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    private static let plain = ISO8601DateFormatter()

    static func parse(_ string: String?) -> Date? {
        guard let string else { return nil }
        return fractional.date(from: string) ?? plain.date(from: string)
    }

    /// 設定タイムゾーン（端末ではなくYoteiFlowの設定）での `HH:mm`
    static func clock(_ string: String?, timeZone: String) -> String {
        guard let date = parse(string) else { return "" }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: timeZone) ?? .current
        formatter.dateFormat = "H:mm"
        return formatter.string(from: date)
    }
}

enum MinutesLabel {
    /// 90 → 「1時間30分」、45 → 「45分」
    static func text(_ minutes: Int) -> String {
        if minutes < 60 { return "\(minutes)分" }
        let hours = minutes / 60
        let rest = minutes % 60
        return rest == 0 ? "\(hours)時間" : "\(hours)時間\(rest)分"
    }
}
