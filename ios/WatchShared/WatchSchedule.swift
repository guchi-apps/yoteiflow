import Foundation

/// `/api/widget/schedule` の応答（`src/types/widget.ts`）。知らない項目は読み飛ばす
struct WatchSchedule: Codable {
    struct Item: Codable {
        let kind: String
        let title: String
        let allDay: Bool
        let start: String?
        let end: String?
        let detail: String?
        let outcome: String?
        var past: Bool
    }

    let timeZone: String
    let date: String
    let items: [Item]
    let unavailable: String?
}

/// 取得の結果。失敗の種類を分けて、画面に「何をすればいいか」を出す
enum WatchScheduleState {
    case ready(WatchSchedule, staleAt: Date?)
    /// iPhoneアプリでログインしておらず、トークンがまだ届いていない
    case noToken
    /// トークンが失効している（iPhoneで再ログインが要る）
    case unauthorized
    case failed
}

enum WatchScheduleAPI {
    private static var defaults: UserDefaults { UserDefaults(suiteName: WatchConfig.appGroup) ?? .standard }
    private static let lastTimeZoneKey = "watch.lastTimeZone"

    /// 最後に取れた応答の設定タイムゾーン。日付の計算に使う（端末のタイムゾーンではなく設定のもの）
    static var lastTimeZone: TimeZone {
        TimeZone(identifier: defaults.string(forKey: lastTimeZoneKey) ?? "") ?? .current
    }

    /// `offset` 日ぶん今日からずらした日付キー（YYYY-MM-DD）
    static func dateKey(offset: Int, now: Date = .now, timeZone: TimeZone = lastTimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let day = calendar.date(byAdding: .day, value: offset, to: now) ?? now
        let parts = calendar.dateComponents([.year, .month, .day], from: day)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    static func fetch(offset: Int, now: Date = .now) async -> WatchScheduleState {
        guard let token = WatchCredentials.load() else { return .noToken }

        let key = dateKey(offset: offset, now: now)
        var components = URLComponents(url: WatchConfig.baseURL.appending(path: "api/widget/schedule"), resolvingAgainstBaseURL: false)!
        // 今日は日付を付けない（サーバーの「今日」を正とする）
        if offset != 0 { components.queryItems = [URLQueryItem(name: "date", value: key)] }

        var request = URLRequest(url: components.url!)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 15

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            if let http = response as? HTTPURLResponse {
                if http.statusCode == 401 {
                    // 失効したトークンと、取っておいた予定は捨てる（ログアウト後に中身を出し続けない）
                    WatchCredentials.clear()
                    clearSaved()
                    return .unauthorized
                }
                if http.statusCode == 200, let schedule = try? JSONDecoder().decode(WatchSchedule.self, from: data) {
                    save(schedule, data: data)
                    return .ready(schedule, staleAt: nil)
                }
            }
        } catch {
            // 通信の失敗。保存してある応答で補う
        }
        return saved(dateKey: key).map { .ready($0.schedule, staleAt: $0.fetchedAt) } ?? .failed
    }

    /// 通信なしで読める直近の応答（文字盤が即座に描くため）
    static func savedSchedule(dateKey: String) -> WatchSchedule? { saved(dateKey: dateKey)?.schedule }

    // MARK: 保存（取得に失敗した回に「H:mm時点」で出す・issue #1881）

    private static func storageKey(_ dateKey: String) -> String { "watch.schedule.\(dateKey)" }

    private static func save(_ schedule: WatchSchedule, data: Data) {
        defaults.set(schedule.timeZone, forKey: lastTimeZoneKey)
        defaults.set(["data": data, "fetchedAt": Date.now.timeIntervalSince1970] as [String: Any], forKey: storageKey(schedule.date))
        pruneSaved(keeping: schedule.date)
    }

    private static func saved(dateKey: String) -> (schedule: WatchSchedule, fetchedAt: Date)? {
        guard let entry = defaults.dictionary(forKey: storageKey(dateKey)),
              let data = entry["data"] as? Data,
              let seconds = entry["fetchedAt"] as? TimeInterval,
              let schedule = try? JSONDecoder().decode(WatchSchedule.self, from: data)
        else { return nil }
        return (schedule, Date(timeIntervalSince1970: seconds))
    }

    /// 日付ごとに増えるため、今日の前後の範囲を外れたものは消す
    private static func pruneSaved(keeping _: String) {
        let valid = Set((-WatchConfig.dateRangeDays...WatchConfig.dateRangeDays).map { storageKey(dateKey(offset: $0)) })
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("watch.schedule.") && !valid.contains(key) {
            defaults.removeObject(forKey: key)
        }
    }

    static func clearSaved() {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("watch.schedule.") {
            defaults.removeObject(forKey: key)
        }
        defaults.removeObject(forKey: lastTimeZoneKey)
    }
}

enum WatchFormat {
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

    static func clock(_ date: Date, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "H:mm"
        return formatter.string(from: date)
    }

    static func clock(_ string: String?, timeZone: TimeZone) -> String {
        parse(string).map { clock($0, timeZone: timeZone) } ?? ""
    }

    /// `date` の日・曜日（設定タイムゾーン）。曜日は「日」〜「土」の1文字
    static func dayAndWeekday(_ date: Date, timeZone: TimeZone) -> (day: String, weekday: String) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let day = calendar.component(.day, from: date)
        let weekday = ["日", "月", "火", "水", "木", "金", "土"][calendar.component(.weekday, from: date) - 1]
        return ("\(day)", weekday)
    }

    /// 次の日付が始まる時刻（文字盤の日付を日替わりで更新するため）
    static func nextMidnight(after date: Date, timeZone: TimeZone) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.nextDate(after: date, matching: DateComponents(hour: 0, minute: 0, second: 0), matchingPolicy: .nextTime)
            ?? date.addingTimeInterval(3600)
    }
}
