import SwiftUI

/// The Apple Health connection: how to make it, and how the last sync went.
struct HealthView: View {
    let model: HealthModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(model.healthLine)
                        .accessibilityIdentifier("health-message")
                    if model.canConnect || model.otherAccount != nil {
                        Button(connectLabel) {
                            Task { await model.connect() }
                        }
                        .disabled(model.isConnecting)
                    }
                    if model.isConnected, UIApplication.shared.backgroundRefreshStatus != .available {
                        Text(SyncMessages.backgroundRefreshOff)
                            .accessibilityIdentifier("background-refresh-off")
                    }
                    if let error = model.error {
                        Text(error)
                            .foregroundStyle(.red)
                            .accessibilityIdentifier("health-error")
                    }
                }
                if model.otherAccount == nil, !model.canConnect || model.outcomeLine != nil {
                    syncSection
                }
                Section {
                    Link("Privacy policy", destination: AppConfig.siteURL.appending(path: "privacy"))
                }
            }
            .navigationTitle("Apple Health")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.canConnect ? "Not now" : "Done") { dismiss() }
                }
            }
        }
    }

    private var connectLabel: String {
        if model.isConnecting { return "Connecting..." }
        return model.otherAccount == nil ? "Connect Apple Health" : "Connect your account instead"
    }

    private var syncSection: some View {
        Section("Sync") {
            if model.isConnected {
                Button(model.isSyncing ? "Syncing..." : "Sync now") {
                    Task { await model.syncNow() }
                }
                .disabled(model.isSyncing)
            }
            Text(model.lastSyncedLine)
                .accessibilityIdentifier("last-synced")
            if let line = model.outcomeLine {
                Text(line)
                    .accessibilityIdentifier("sync-outcome")
            }
        }
    }
}
