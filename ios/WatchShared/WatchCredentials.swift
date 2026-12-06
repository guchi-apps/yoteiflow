import Foundation
import Security

/// Apple Watch側のウィジェット用トークンの保管場所（issue #1881）。
///
/// iPhoneのApp GroupはApple Watchと共有されないため、iPhoneアプリが WatchConnectivity で渡した
/// トークンを、Watch上のApp Group（Watchアプリと文字盤の拡張が共有）のKeychainへ置く。
/// 読み取り専用のトークンで、`/api/widget/*` だけが読める（iPhoneのウィジェットと同じ）。
enum WatchCredentials {
    private static let service = "com.gucchii.yoteiflow.watch-token"

    private static var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccessGroup as String: WatchConfig.appGroup,
        ]
    }

    @discardableResult
    static func save(token: String) -> Bool {
        guard let data = token.data(using: .utf8) else { return false }
        let update = SecItemUpdate(baseQuery as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return true }
        guard update == errSecItemNotFound else { return false }

        var item = baseQuery
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    static func load() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func clear() {
        SecItemDelete(baseQuery as CFDictionary)
    }
}
