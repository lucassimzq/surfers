import ActivityKit
import SwiftUI
import WidgetKit

/// Work you are waiting for, on the Lock Screen and in the Dynamic Island. The app starts it when you leave it while
/// something is being worked on (Sources/App/LockScreenWork.swift); your computer moves it along.
struct WorkOnLockScreen: Widget {
    /// The island keeps its size, so words past this would be cut. On the Lock Screen they grow further (WorkCard).
    private static let inIsland = ...DynamicTypeSize.xLarge

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkActivity.self) { context in
            WorkCard(work: context.attributes, now: context.state, stale: context.isStale)
                .padding(14)
                .widgetURL(WorkLink.url(context.attributes.key, account: context.attributes.account))
        } dynamicIsland: { context in
            let (work, now, stale) = (context.attributes, context.state, context.isStale)
            return DynamicIsland {
                // Both sides start beside the camera, the words under it: these stand with the words.
                DynamicIslandExpandedRegion(.leading) {
                    WorkFace(id: work.face).frame(maxHeight: .infinity, alignment: .bottom).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    WorkEnd(work: work, now: now, stale: stale)
                        .frame(height: 38).frame(maxHeight: .infinity, alignment: .bottom).padding(.trailing, 4)
                        .dynamicTypeSize(Self.inIsland)
                }
                DynamicIslandExpandedRegion(.center) {
                    WorkWords(work: work, now: now, stale: stale).frame(maxWidth: .infinity, alignment: .leading)
                        .dynamicTypeSize(Self.inIsland)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if let steps = now.steps, !stale { WorkSteps(steps: steps).padding(.horizontal, 4).padding(.top, 6) }
                }
            } compactLeading: {
                CatAvatarView(id: work.face, size: 22, blink: false)
            } compactTrailing: {
                WorkGlance(work: work, now: now, stale: stale).dynamicTypeSize(Self.inIsland)
            } minimal: {
                if now.needs || now.over { WorkEnding(now: now) } else { CatAvatarView(id: work.face, size: 20, blink: false) }
            }
            .widgetURL(WorkLink.url(work.key, account: work.account))
        }
    }
}
