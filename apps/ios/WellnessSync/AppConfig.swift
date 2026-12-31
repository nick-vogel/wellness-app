import Foundation

enum AppConfig {
    /// The cms origin, from the `WELLNESS_SERVER_URL` build setting through
    /// the Info.plist: localhost in Debug, production in Release.
    static let serverURL = url(forKey: "WellnessServerURL")

    /// The site the app shows, from `WELLNESS_SITE_URL`. The same origin as the
    /// cms in production, and its own port in Debug.
    static let siteURL = url(forKey: "WellnessSiteURL")

    private static func url(forKey key: String) -> URL {
        guard
            let raw = Bundle.main.object(forInfoDictionaryKey: key) as? String,
            let url = URL(string: raw), url.scheme != nil
        else { fatalError("\(key) is missing from the Info.plist. Check its build setting.") }
        return url
    }
}
