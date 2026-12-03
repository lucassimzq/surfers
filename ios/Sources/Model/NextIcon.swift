import Foundation

/// A next step's symbol, from its words, so Merge or Take screenshots stand out at a glance (fewer words, more icons).
/// The label always stays, since it is what gets sent; a step that matches nothing gets no symbol rather than a wrong
/// one. The Mac's nextIcon in app/src/shared/next-steps.ts is the same table: keep them in step.
enum NextIcon {
    private static let table: [(String, String)] = [
        (#"^merge\b"#, "arrow.triangle.merge"),
        (#"\b(pull request|pr)\b"#, "arrow.triangle.pull"),
        (#"\bscreenshots?\b"#, "camera"),
        (#"\btests?\b"#, "flask"),
        (#"^(fix|repair)\b"#, "wrench.and.screwdriver"),
        (#"^(search|find|look up|research)\b"#, "magnifyingglass"),
    ]

    static func of(_ label: String) -> String? {
        table.first { label.range(of: $0.0, options: [.regularExpression, .caseInsensitive]) != nil }?.1
    }
}
