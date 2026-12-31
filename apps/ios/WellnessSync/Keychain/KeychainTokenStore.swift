import Foundation
import Security

/// The sync token in the Keychain, as a generic password item.
///
/// It has no unit test: the Keychain needs a signed host app and real
/// entitlements. The Simulator check in apps/ios/README.md saves, replaces and
/// uses it. Every call blocks the calling thread (Apple, SecItemAdd), so
/// callers keep it off the main actor.
struct KeychainTokenStore: TokenStore {
    // The app's bundle ID, so a build with another bundle ID keeps its own item.
    private let service = Bundle.main.bundleIdentifier ?? "wellness"
    private let account = "sync-token"

    struct Failure: Error {
        let status: OSStatus
    }

    private var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    func read() throws -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw Failure(status: status) }
        return String(data: data, encoding: .utf8)
    }

    func save(_ token: String) throws {
        let data = Data(token.utf8)
        var add = baseQuery
        add[kSecValueData as String] = data
        // Readable after the first unlock so #59's background wakes can sync,
        // and never copied to another device or to iCloud.
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        var status = SecItemAdd(add as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(baseQuery as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    func remove() throws {
        let status = SecItemDelete(baseQuery as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }
}
