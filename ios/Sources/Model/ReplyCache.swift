import Foundation
import SwiftUI

/// Thread-safe in-memory cache for reply parsing (`ReplyFormat.blocks` / `bubbles`) and inline Markdown (`AttributedString`).
/// Prevents re-parsing Markdown and regexes on every chat open, scroll, or state refresh, and allows pre-warming off the main thread.
final class ReplyCache: @unchecked Sendable {
    static let shared = ReplyCache()

    final class BlocksBox: NSObject {
        let blocks: [ReplyBlock]
        init(_ blocks: [ReplyBlock]) { self.blocks = blocks }
    }

    final class BubblesBox: NSObject {
        let bubbles: [ReplyBubble]
        let next: [String]
        let choose: (question: String, choices: [ReplyChoice])?
        init(_ bubbles: [ReplyBubble], _ next: [String], _ choose: (question: String, choices: [ReplyChoice])?) {
            self.bubbles = bubbles
            self.next = next
            self.choose = choose
        }
    }

    final class InlineBox: NSObject {
        let attributed: AttributedString
        init(_ attributed: AttributedString) { self.attributed = attributed }
    }

    private let blocksCache: NSCache<NSString, BlocksBox> = {
        let c = NSCache<NSString, BlocksBox>()
        c.countLimit = 600
        return c
    }()

    private let bubblesCache: NSCache<NSString, BubblesBox> = {
        let c = NSCache<NSString, BubblesBox>()
        c.countLimit = 600
        return c
    }()

    private let inlineCache: NSCache<NSString, InlineBox> = {
        let c = NSCache<NSString, InlineBox>()
        c.countLimit = 2500
        return c
    }()

    func blocks(_ text: String) -> [ReplyBlock] {
        let key = text as NSString
        if let hit = blocksCache.object(forKey: key) { return hit.blocks }
        let parsed = ReplyFormat.blocks(text)
        blocksCache.setObject(BlocksBox(parsed), forKey: key)
        return parsed
    }

    func bubbles(_ text: String) -> (bubbles: [ReplyBubble], next: [String], choose: (question: String, choices: [ReplyChoice])?) {
        let key = text as NSString
        if let hit = bubblesCache.object(forKey: key) {
            return (hit.bubbles, hit.next, hit.choose)
        }
        let grouped = ReplyFormat.bubbles(blocks(text))
        bubblesCache.setObject(BubblesBox(grouped.bubbles, grouped.next, grouped.choose), forKey: key)
        return grouped
    }

    func inline(_ text: String, mentionNames: [String] = []) -> AttributedString {
        let keyStr = mentionNames.isEmpty ? text : text + "\u{0000}" + mentionNames.joined(separator: "\u{0001}")
        let key = keyStr as NSString
        if let hit = inlineCache.object(forKey: key) { return hit.attributed }
        let base: AttributedString
        if mentionNames.isEmpty {
            base = Self.buildInline(text)
        } else {
            let plainKey = text as NSString
            let plain: AttributedString
            if let plainHit = inlineCache.object(forKey: plainKey) {
                plain = plainHit.attributed
            } else {
                plain = Self.buildInline(text)
                inlineCache.setObject(InlineBox(plain), forKey: plainKey)
            }
            base = MentionTags.tag(plain, names: mentionNames)
        }
        inlineCache.setObject(InlineBox(base), forKey: key)
        return base
    }

    /// Parses and caches blocks, bubbles, and all inline AttributedStrings for a page of messages.
    /// Safe to call from any background thread (e.g. while a chat screen slides in).
    func prewarm(_ messages: ArraySlice<Message>, mentionNames: [String] = []) {
        for m in messages where m.role == "assistant" && !m.text.isEmpty {
            let grouped = bubbles(m.text)
            for bubble in grouped.bubbles {
                for block in bubble.blocks {
                    prewarmBlock(block, mentionNames: mentionNames)
                }
            }
            if let choose = grouped.choose {
                _ = inline(choose.question, mentionNames: mentionNames)
                for c in choose.choices {
                    _ = inline(c.name, mentionNames: mentionNames)
                    if let line = c.line { _ = inline(line, mentionNames: mentionNames) }
                }
            }
        }
    }

    private func prewarmBlock(_ block: ReplyBlock, mentionNames: [String]) {
        switch block {
        case let .answer(s), let .heading(s), let .label(s), let .paragraph(s), let .quote(s):
            _ = inline(s, mentionNames: mentionNames)
        case let .bullets(items), let .numbered(_, items):
            for item in items { _ = inline(item, mentionNames: mentionNames) }
        case let .warning(_, body):
            if !body.isEmpty { _ = inline(body, mentionNames: mentionNames) }
        case .code, .table, .next, .choose:
            break
        }
    }

    /// Inline Markdown (bold, italics, code, links; bare addresses become links, PR links get short names),
    /// plus :unchecked[claim] as a dotted underline and a "Not checked" tag.
    static func buildInline(_ text: String) -> AttributedString {
        var out = AttributedString()
        for part in ReplyFormat.uncheckedParts(text) {
            var piece = (try? AttributedString(markdown: Links.linkify(part.text), options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(part.text)
            if part.unchecked {
                piece.underlineStyle = Text.LineStyle(pattern: .dot, color: Theme.ink3)
                out += piece
                var tag = AttributedString("\u{00A0}Not checked\u{00A0}")
                tag.font = Font.caption.weight(.medium)
                tag.foregroundColor = Theme.ink2
                tag.backgroundColor = Theme.raised
                out += AttributedString(" ")
                out += tag
            } else {
                out += piece
            }
        }
        // Links look like links: the app's tint is ink, so they read as plain words otherwise.
        for run in out.runs where run.link != nil {
            out[run.range].foregroundColor = Theme.work
            out[run.range].underlineStyle = .single
        }
        return out
    }
}
