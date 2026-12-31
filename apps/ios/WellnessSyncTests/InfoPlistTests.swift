import Foundation
import Testing
@testable import WellnessSync

// App Store Connect refuses an upload that links HealthKit's authorization call
// without both purpose strings, although this app only reads (wellness#60).
// This sees the Debug app the tests run in. The Release archive has its own
// build settings, so check its Info.plist before an upload.
//
// iOS ends an app that opens the camera with no purpose string, which is what
// the barcode scanner does here (wellness#115).
struct InfoPlistTests {
    @Test(arguments: [
        "NSHealthShareUsageDescription", "NSHealthUpdateUsageDescription", "NSCameraUsageDescription",
    ])
    func theAppGivesAPurposeForEachPermission(key: String) throws {
        let purpose = try #require(Bundle.main.object(forInfoDictionaryKey: key) as? String)
        #expect(!purpose.isEmpty)
    }
}
