import SwiftUI
import WatchConnectivity
import WatchKit
import WidgetKit

/// Apple Watchのアプリ（issue #1881）。文字盤をタップすると開き、1日ごとの予定を見られる。
@main
struct YoteiFlowWatchApp: App {
    @WKApplicationDelegateAdaptor(WatchAppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup { ScheduleDayView() }
    }
}

final class WatchAppDelegate: NSObject, WKApplicationDelegate {
    func applicationDidFinishLaunching() {
        PhoneLink.shared.activate()
    }
}

/// iPhoneアプリから届くウィジェット用トークンの受け口。
/// applicationContext は最後の1件が端末に残り、Watchアプリが動いていないときに送られた分も次の起動で届く。
final class PhoneLink: NSObject, WCSessionDelegate {
    static let shared = PhoneLink()

    func activate() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        session.activate()
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        // 起動前に届いていたものを取り込む
        apply(session.receivedApplicationContext)
    }

    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        apply(applicationContext)
    }

    private func apply(_ context: [String: Any]) {
        guard let token = context[WatchConfig.tokenContextKey] as? String else { return }
        if token.isEmpty {
            // iPhoneでログアウトされた。トークンも取っておいた予定も消す
            WatchCredentials.clear()
            WatchScheduleAPI.clearSaved()
        } else if WatchCredentials.load() != token {
            WatchCredentials.save(token: token)
        }
        WidgetCenter.shared.reloadAllTimelines()
        NotificationCenter.default.post(name: .watchTokenChanged, object: nil)
    }
}

extension Notification.Name {
    static let watchTokenChanged = Notification.Name("com.gucchii.yoteiflow.watchTokenChanged")
}
