import SwiftUI

@main
struct SurfersApp: App {
    /// Owns the store, and takes notifications and the push token from iOS (Notifications.swift).
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    private var accounts: Accounts { delegate.accounts }
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            AccountsView(accounts: accounts)
                .tint(Theme.ink)
                // iOS closes the connection while the app is in the background. Pick it up again on return.
                .onChange(of: phase) { was, now in
                    let store = accounts.front
                    if now != .active { store.flushTaps() }
                    // iOS lets an app start it only until it is out of sight.
                    if now == .inactive, was == .active { LockScreenWork.shared.leave(store) }
                    if now == .background { accounts.wentAway() }
                    if now == .active {
                        accounts.cameBack()
                        LockScreenWork.shared.back(store)
                        if store.signedIn, store.relay.standing == .approved { Task { await AppDelegate.start() } }
                        // Anything shared to Surfers from another app while it was away goes now.
                        Task { await accounts.sendShared() }
                    }
                }
        }
    }
}
