import ActivityKit
import Foundation

/// ライブアクティビティ（記録中の表示・#971）をアプリ側で面倒を見る。
///
/// 開始・更新・終了はサーバーからのAPNsが担い、ここでは (1) push-to-start / activity push token の
/// 受け取りと登録、(2) 起動時・前面に戻ったときの食い違いの片付けだけを行う。
@MainActor
final class LiveActivityCoordinator {
    static let shared = LiveActivityCoordinator()

    /// push-to-start トークン（16進）。ログイン済みのWebViewから登録する
    private(set) var pushToStartToken: String?
    var onPushToStartToken: (() -> Void)?

    private var started = false

    /// 設定 ▸ 活動記録で「ライブアクティビティを表示」をオフにされたか（#1297）。端末ごとに持つ
    /// （iPhoneとiPadで別々に選べる）。立っている間は push-to-start トークンを登録せず、起動時の
    /// 突き合わせでも表示しない。push-to-start のすれ違いで出たものはすぐ終わらせる
    var isOptedOut: Bool {
        get { UserDefaults.standard.bool(forKey: "liveActivityOptOut") }
        set { UserDefaults.standard.set(newValue, forKey: "liveActivityOptOut") }
    }

    func startObserving() {
        guard !started, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        started = true

        if #available(iOS 17.2, *) {
            Task {
                for await data in Activity<RecordingActivityAttributes>.pushToStartTokenUpdates {
                    pushToStartToken = data.map { String(format: "%02x", $0) }.joined()
                    onPushToStartToken?()
                }
            }
        }

        // 新しいアクティビティ（push-to-start で OS が作ったもの・アプリが作ったもの）の
        // push token は、WebViewが無くても停止専用トークンで直接登録する
        Task {
            for await activity in Activity<RecordingActivityAttributes>.activityUpdates {
                // オフにした後に届いた push-to-start（サーバーの登録の削除とすれ違った等）は出さない
                if isOptedOut {
                    await activity.end(nil, dismissalPolicy: .immediate)
                    continue
                }
                observeToken(of: activity)
                // 同じ記録の表示が2つ並ばないよう、新しく出たもの以外を終わらせる（#1824）。
                // 開始の直後に push-to-start（サーバー）とアプリの突き合わせの request が重なりうる（どちらも今の記録）。
                // 受け取った方が有効なときだけ片付ける。両方が順に届いても、先に処理した方が後の方を
                // 終わらせ、後の方は終了済みとして何もしないため、表示が0件にならない
                if Self.isLive(activity) { await endOthers(than: activity) }
            }
        }
        for activity in Activity<RecordingActivityAttributes>.activities { observeToken(of: activity) }
    }

    private func observeToken(of activity: Activity<RecordingActivityAttributes>) {
        Task {
            for await token in activity.pushTokenUpdates {
                // 表示中の内容を添えると、サーバーが今の記録と食い違うときに end / update を返してくれる
                // （登録が停止より遅れた場合の取り残しを防ぐ・#1280）。裏起動の短い時間で通信が落ちることが
                // あるため、2回までやり直す
                for attempt in 0..<3 {
                    if attempt > 0 { try? await Task.sleep(for: .seconds(2)) }
                    if await LiveActivityClient.registerActivityToken(token, state: activity.content.state) { break }
                }
            }
        }
    }

    /// サーバーの記録中（停止専用トークンで `/api/shortcuts/activity/running` を読む。DBの1行だけで済む）と、
    /// 手元のアクティビティを突き合わせる。食い違うものは終わらせ、1つも無いときだけ表示する
    func reconcile() async {
        if isOptedOut {
            await LiveActivityClient.endAll()
            return
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled,
              ActivityStopCredentials.load() != nil,
              case .running(let running) = await LiveActivityClient.fetchRunning()
        else { return }

        // iOSが8時間で終わらせたアクティビティは、ロック画面にしばらく残るが内容はもう更新できない（#1824）。
        // 表示中に数えると update するだけで作り直さないため、外して即時に消す
        var activities: [Activity<RecordingActivityAttributes>] = []
        for activity in Activity<RecordingActivityAttributes>.activities {
            if Self.isLive(activity) {
                activities.append(activity)
            } else {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
        let existing = activities.map {
            LiveActivityReconcile.Running(
                title: $0.content.state.title,
                startedAtEpoch: $0.content.state.startedAtEpoch,
                transit: $0.content.state.transit
            )
        }

        let actions = LiveActivityReconcile.decide(running: running, existing: existing)
        // 変えるものが無くても、乗換案内は時刻が進んでいる。同じ内容で更新して描き直させる（#1964）
        if actions.isEmpty, let shown = activities.first, shown.content.state.transit != nil {
            await shown.update(Self.content(shown.content.state))
        }

        for action in actions {
            switch action {
            case .request(let item):
                let state = RecordingActivityAttributes.ContentState(
                    title: item.title, startedAtEpoch: item.startedAtEpoch, transit: item.transit
                )
                _ = try? Activity.request(
                    attributes: RecordingActivityAttributes(),
                    content: Self.content(state),
                    pushType: .token
                )
            case .end(let index):
                await activities[index].end(nil, dismissalPolicy: .immediate)
            case .update(let index, let item):
                let state = RecordingActivityAttributes.ContentState(
                    title: item.title, startedAtEpoch: item.startedAtEpoch, transit: item.transit
                )
                await activities[index].update(Self.content(state))
            }
        }
    }

    /// 次の発車・到着で古い扱いにする。OSがそこで描き直し、乗換案内が切り替わる（#1964）
    private static func content(
        _ state: RecordingActivityAttributes.ContentState
    ) -> ActivityContent<RecordingActivityAttributes.ContentState> {
        .init(
            state: state,
            staleDate: state.transit.flatMap { TransitProgress.nextBoundary(rides: $0.rides, after: Date()) }
        )
    }

    /// 内容を更新できる状態か（終了・消去済みでない）
    private static func isLive(_ activity: Activity<RecordingActivityAttributes>) -> Bool {
        switch activity.activityState {
        case .active, .stale: return true
        default: return false
        }
    }

    private func endOthers(than activity: Activity<RecordingActivityAttributes>) async {
        for other in Activity<RecordingActivityAttributes>.activities where other.id != activity.id {
            await other.end(nil, dismissalPolicy: .immediate)
        }
    }

    /// ログアウト時。表示中のアクティビティを終わらせ、停止専用トークンを消す
    func signOut() {
        ActivityStopCredentials.clear()
        SleepFocusDiagnostics.clear()
        pushToStartToken = nil
        Task { await LiveActivityClient.endAll() }
    }
}
