import Foundation
import WatchConnectivity

/// ウィジェット用トークンをApple Watchへ渡す（issue #1881）。
///
/// iPhoneのApp GroupはApple Watchと共有されないため、Watchのアプリ・文字盤は自分でサーバーへ予定を
/// 取りに行く。そのトークンをここから WatchConnectivity の applicationContext で渡す。
/// 最後の1件が端末に残るため、Watchアプリが動いていない間や、ペアリング・Watchアプリの導入より前に
/// 送った分も、あとから届く。空文字を送るとWatch側がトークンと取っておいた予定を消す（ログアウト）。
final class WatchSync: NSObject, WCSessionDelegate {
    static let shared = WatchSync()

    /// WatchConfig.tokenContextKey と揃える（`ios/scripts/check-consistency.mjs` が照合する）
    private let contextKey = "widgetToken"

    func activate() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        session.activate()
    }

    /// `token` が nil ならログアウトとして空文字を送る
    func send(token: String?) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated else {
            activate()
            return
        }
        guard session.isPaired, session.isWatchAppInstalled else { return }
        try? session.updateApplicationContext([contextKey: token ?? ""])
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        resend()
    }

    /// Watchアプリが後から入ったときも、いま持っているトークンを渡す
    func sessionWatchStateDidChange(_ session: WCSession) {
        resend()
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    private func resend() {
        send(token: WidgetCredentials.load())
    }
}
