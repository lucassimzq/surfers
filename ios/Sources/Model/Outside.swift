import Foundation

/// Text from outside in a task's brief (a webhook's payload): the Mac puts it in a marked block for the agent
/// (app/src/shared/outside.ts). On screen it reads as where it is from, then the text, the same as showOutside there.
enum Outside {
    static func shown(_ text: String) -> String {
        guard text.contains("<outside-") else { return text }
        return text.replacing(/\[Text from outside \(([^)\]\n]*)\):[^\]\n]*\]\n<outside-([0-9a-f]{12})>\n([\s\S]*?)\n<\/outside-\2>/) { m in
            "From outside (\(m.1)):\n\(m.3)"
        }
    }
}
