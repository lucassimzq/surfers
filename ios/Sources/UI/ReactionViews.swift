import SwiftUI
import UIKit

/// An emoji on a bubble's corner, as on the Mac (app/src/ui/reaction.tsx; owner's pick, 2026-12-28): a 22pt badge over
/// the bubble's edge, clear of its words. It takes no room, so nothing moves when it comes.
struct EmojiBadge: View {
    static let size: CGFloat = 22
    /// How far it hangs out of the bubble: to the side and above.
    static let out = CGSize(width: 9, height: 13)
    let emoji: String
    let label: String
    /// When it was put there (ms): one that has just come pops in.
    var at: Double = 0
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var there: Bool

    init(emoji: String, label: String, at: Double = 0) {
        self.emoji = emoji
        self.label = label
        self.at = at
        _there = State(initialValue: Date().timeIntervalSince1970 * 1000 - at > 5000)
    }

    var body: some View {
        Image(uiImage: EmojiArt.image(emoji, size: 13))
            .frame(width: Self.size, height: Self.size)
            .background(Theme.crew, in: Circle())
            .padding(2)
            .background(Theme.bg, in: Circle())
            .padding(-2)
            .scaleEffect(there || still ? 1 : 0.5)
            .opacity(there ? 1 : 0)
            .onAppear {
                guard !there else { return }
                withAnimation(still ? .linear(duration: 0.1) : .spring(duration: 0.35, bounce: 0.25)) { there = true }
            }
            .accessibilityElement()
            .accessibilityLabel(label)
    }
}

/// An emoji drawn as a picture of just its ink, so it is centred by what you see: the font leaves uneven room round it.
@MainActor
enum EmojiArt {
    private static var made: [String: UIImage] = [:]

    static func image(_ emoji: String, size: CGFloat) -> UIImage {
        let key = "\(emoji) \(size)"
        if let was = made[key] { return was }
        let scale: CGFloat = 3
        let room = CGSize(width: size * 2, height: size * 2)
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        let whole = UIGraphicsImageRenderer(size: room, format: format).image { _ in
            (emoji as NSString).draw(at: CGPoint(x: size * 0.4, y: size * 0.3), withAttributes: [.font: UIFont.systemFont(ofSize: size)])
        }
        var out = whole
        if let cg = whole.cgImage, let ink = inkBox(cg), let cut = cg.cropping(to: ink) {
            // Even pixels both ways, so it can sit exactly in the middle of its (even) badge.
            let w = cut.width + cut.width % 2, h = cut.height + cut.height % 2
            let to = CGSize(width: CGFloat(w) / scale, height: CGFloat(h) / scale)
            out = UIGraphicsImageRenderer(size: to, format: format).image { _ in
                UIImage(cgImage: cut, scale: scale, orientation: .up).draw(in: CGRect(origin: .zero, size: to))
            }
        }
        out = out.withRenderingMode(.alwaysOriginal)
        made[key] = out
        return out
    }

    private static func inkBox(_ cg: CGImage) -> CGRect? {
        let w = cg.width, h = cg.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        var l = w, r = -1, t = h, b = -1
        for y in 0..<h { for x in 0..<w where px[(y * w + x) * 4 + 3] > 40 { l = min(l, x); r = max(r, x); t = min(t, y); b = max(b, y) } }
        return r < 0 ? nil : CGRect(x: l, y: t, width: r - l + 1, height: b - t + 1)
    }
}

extension View {
    /// The agents' emoji on your bubble, top left; in a group, one after another.
    @ViewBuilder
    func reactions(_ shown: [Reactions.Shown], name: @escaping (String?) -> String) -> some View {
        if shown.isEmpty { self } else {
            overlay(alignment: .topLeading) {
                ZStack(alignment: .topLeading) {
                    ForEach(Array(shown.enumerated()), id: \.element.id) { i, r in
                        EmojiBadge(emoji: r.emoji, label: "\(name(r.botId)) reacted with \(r.emoji)", at: r.at).offset(x: CGFloat(i) * 18)
                    }
                }
                .offset(x: -EmojiBadge.out.width, y: -EmojiBadge.out.height)
            }
        }
    }

    /// Your emoji on an agent's reply, top right.
    @ViewBuilder
    func yourReaction(_ emoji: String?) -> some View {
        if let emoji {
            overlay(alignment: .topTrailing) {
                EmojiBadge(emoji: emoji, label: "You reacted with \(emoji)")
                    .id(emoji)
                    .offset(x: EmojiBadge.out.width, y: -EmojiBadge.out.height)
            }
        } else { self }
    }
}

/// The emoji at the top of a reply's menu. The one already on it takes it off.
struct ReactMenu: View {
    @Environment(AppStore.self) private var store
    let id: String
    let yours: String?

    var body: some View {
        ControlGroup {
            ForEach(Reactions.offered, id: \.self) { e in
                Button { store.react(to: id, with: e == yours ? "" : e) } label: {
                    Label { Text(e == yours ? "Take \(e) off" : "React with \(e)") } icon: { Image(uiImage: EmojiArt.image(e, size: 22)) }
                }
            }
        }
        .controlGroupStyle(.palette)
    }
}

/// Under your message: what a promised reply waits for, or where it is.
struct LaterLine: View {
    let line: Reactions.Line
    var body: some View {
        HStack(spacing: 4) {
            if case .came = line { Image(systemName: "checkmark") } else { Image(systemName: "clock") }
            Text(line.words)
        }
        .font(.caption)
        .foregroundStyle(Theme.ink3)
        .accessibilityElement(children: .combine)
    }
}
