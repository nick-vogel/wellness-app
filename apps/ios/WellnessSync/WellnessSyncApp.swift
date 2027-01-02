import SwiftUI

@main
struct WellnessSyncApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase

    private var web: WebModel { AppContainer.shared.web }
    private var health: HealthModel { AppContainer.shared.health }

    var body: some Scene {
        WindowGroup {
            RootView(web: web, health: health)
                .onChange(of: scenePhase, initial: true) { _, phase in
                    guard phase == .active else { return }
                    Task {
                        #if DEBUG
                        await web.useSimulatorCheckSession()
                        #endif
                        web.loadIfNeeded()
                        await health.opened()
                        health.offerIfNeeded(on: web.page)
                        await health.learnAccount()
                    }
                }
        }
    }
}
