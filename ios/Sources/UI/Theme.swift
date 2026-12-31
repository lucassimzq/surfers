import SwiftUI
import UIKit

/// The app's colours, the same tokens as the Mac app (design/tokens.json there). Light first, dark follows the phone.
/// Yellow only ever means "needs you". Finished work you haven't seen gets a neutral grey badge.
enum Theme {
    /// The ground (Messages style, owner's pick 2026-12-08): pure white, and a soft black in the dark (the Mac's --sheet).
    /// One family of greys with no tint, the Mac's own since 2026-12-28 and here since 2027-01-01.
    static let bg = pair(0xFFFFFF, 0x121212)
    static let raised = pair(0xF1F1EE, 0x1E1E1E)
    /// Crew reply bubbles (the Mac's --crew). Keep the two in step.
    static let crew = pair(0xF1F1EE, 0x1E1E1E)
    static let hover = pair(0xE4E4DF, 0x282828)
    static let line = pair(0xE7E7E3, 0x222222)
    /// The 1px edge around a task card; `line` is too faint on the chat ground.
    static let edge = pair(0xD8D8D3, 0x2E2E2E)
    static let ink = pair(0x1A1B1E, 0xEDEDED)
    static let ink2 = pair(0x565960, 0xA6A6A6)
    static let ink3 = pair(0x6B6E76, 0x8A8A8A)
    /// The quietest text: a time or a mark at rest (the Mac's --ink4). About 3.4:1 on the ground, so
    /// only for words you can do without.
    static let ink4 = pair(0x82858C, 0x6A6A6A)
    /// The sidebar's ground, behind the chat, and the open chat's row on it: one tone step each, as on the Mac.
    static let side = pair(0xF1F1EE, 0x0E0E0E)
    static let sideOn = pair(0xE4E4DF, 0x1E1E1E)
    /// The circle behind an unread count (the Mac's --count): see-through, so it stays one step above what it is on.
    static let count = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(Theme.ink).resolvedColor(with: $0).withAlphaComponent(0.17) : UIColor(Theme.ink).resolvedColor(with: $0).withAlphaComponent(0.11) })
    static let onInk = pair(0xFFFFFF, 0x121212)
    static let work = pair(0x2F5BFF, 0x8FA8FF)
    /// Apps: the tag and pill icon colour, and the tag's ground.
    static let app = pair(0x0B6A5D, 0x5ED6BC)
    static let appSoft = pair(0xDDF2EC, 0x173A33)
    /// The welcome motto's initials and wave: the brand orange (the Mac's --motto).
    static let motto = pair(0xC2501A, 0xFF8A4F)
    /// Inverted motto orange for @mentions inside your ink bubble (light on dark bubble, dark on light bubble).
    static let mottoOnInk = pair(0xFF8A4F, 0xC2501A)
    static let signal = pair(0xFFD60A, 0xFFD60A)
    /// The "needs you" mark (the Mac's --need): the signal yellow, a darker gold on light grounds where a thin yellow line fades away.
    static let need = pair(0xC29700, 0xFFD60A)
    static let sigSoft = pair(0xFFF4C2, 0x3A3211)
    static let sigInk = pair(0x5C4600, 0xFFE27A)
    /// An answer's row on the yellow card: white in the light, a step up from the yellow in the dark.
    static let answer = pair(0xFFFFFF, 0x514A2F)
    static let add = pair(0x17753A, 0x5FD38D)
    static let del = pair(0xB42318, 0xFF8B82)
    /// Pull requests only: amber for checks running or waiting for review (yellow stays Needs you), with darker words,
    /// and GitHub's purple for merged.
    static let wait = pair(0xE8930C, 0xF5A623)
    static let waitInk = pair(0x8A4B00, 0xFFC266)
    static let merge = pair(0x8250DF, 0xA371F7)

    /// The smallest side of anything a finger taps. Smaller-looking controls widen their tap area to this.
    static let hit: CGFloat = 44

    /// Corner radii, by what the surface is. New surfaces pick one of these.
    enum Radius {
        /// Chips, thumbnails and boxes inside a card.
        static let small: CGFloat = 10
        /// Boxes to type in, pictures, file rows.
        static let button: CGFloat = 12
        /// Everything you press with words on it: half of the 44 a tap needs, so one line is a capsule, and more lines
        /// keep the same corners.
        static let round: CGFloat = 22
        /// Cards and rows.
        static let card: CGFloat = 16
        /// Panels: the message box, question cards.
        static let panel: CGFloat = 22
        /// Chat bubbles, yours and the crew's (owner's pick, 2026-12-04: calmer, Grok-sized bubbles).
        static let bubble: CGFloat = 18
    }

    /// The pills over the message box: how tall they look. Their tap area is `hit`.
    static let pillHeight: CGFloat = 36

    /// Symbols that stand for an ending keep its colour everywhere (the Mac's .ic-git-merge and friends): merged purple,
    /// resolved or passed green, closed grey. Nil: the caller's own colour.
    static func symbolTint(_ symbol: String) -> Color? {
        switch symbol {
        case "arrow.triangle.merge": return merge
        case "checkmark.circle", "checkmark.circle.fill": return add
        case "xmark.circle": return ink3
        default: return nil
        }
    }

    /// A pull request tone's colour (PullRequest.tone): the dot and icon one, or with words the readable one.
    static func pr(_ tone: String?, words: Bool = false) -> Color {
        switch tone {
        case "ready": return add
        case "wait": return words ? waitInk : wait
        case "fail": return del
        case "merged": return merge
        default: return words ? ink2 : ink3
        }
    }

    /// Review's six syntax colours, for code in the file viewer. The Mac names them kw, str, num, fn, type, com.
    static func syntax(_ kind: String?) -> Color? {
        switch kind {
        case "kw": return pair(0x6A2FC2, 0xC4A2FF)
        case "str": return pair(0x8F3E0C, 0xFFAE80)
        case "num", "fn": return pair(0x2448D6, 0x8FA8FF)
        case "type": return pair(0x0B6A5D, 0x5ED6BC)
        case "com": return pair(0x575B63, 0x9AA0AA)
        default: return nil
        }
    }

    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
}

// MARK: - Small shared pieces

/// The ink button, and its quiet grey sibling.
struct InkButton: ButtonStyle {
    var quiet = false
    var wide = false
    /// For the one button on a screen that removes something.
    var danger = false
    /// For labels written by an agent, like answer choices: wrap onto more lines, left-aligned, instead of being cut to one.
    var wrap = false
    /// A quiet button's own fill: white on the yellow card, where grey would look dirty.
    var fill: Color = Theme.hover

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .lineLimit(wrap ? nil : 1)
            .multilineTextAlignment(wrap ? .leading : .center)
            .fixedSize(horizontal: false, vertical: wrap)
            .padding(.horizontal, 18)
            .padding(.vertical, wrap ? 10 : 0)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: wide ? Theme.hit : 40, alignment: wrap ? .leading : .center)
            .background(quiet ? fill : Theme.ink, in: RoundedRectangle(cornerRadius: Theme.Radius.round, style: .continuous))
            .foregroundStyle(danger ? Theme.del : quiet ? Theme.ink : Theme.onInk)
            .opacity(configuration.isPressed ? 0.7 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// How long a row stays pressed after the finger lifts: long enough to see over the push that follows.
enum PressLook {
    static let hold: Duration = .milliseconds(350)
}

/// A row on the screen's ground (projects, bots, search results): a grey block behind it while pressed.
/// It comes on at once and stays a moment after the finger lifts, so a tap always shows, even when the next
/// screen takes a moment.
struct RowPress: ButtonStyle {
    var radius: CGFloat = 16
    func makeBody(configuration: Configuration) -> some View { Pressed(configuration: configuration, radius: radius, card: false) }
}

/// A card that already has its own fill (task cards, count chips, result rows): a light ink veil while pressed.
/// A small Liquid Glass capsule button, like the Board and Results pills over the message box. On iOS 26 the glass
/// is interactive (it lights up from the touch point), and the pill swells a little while pressed; earlier iOS gets a
/// thin blur with the same swell.
struct GlassPillPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { GlassPill(configuration: configuration) }
}

private struct GlassPill: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.accessibilityReduceMotion) private var calm

    var body: some View {
        let on = configuration.isPressed && !calm
        Group {
            if #available(iOS 26, *) {
                // Plain glass: the interactive kind can take the touch before the button does.
                configuration.label
                    .font(.footnote.weight(.medium))
                    .padding(.horizontal, 13)
                    .frame(minHeight: Theme.pillHeight)
                    .glassEffect(.regular, in: Capsule())
                    .overlay { Capsule().fill(Theme.ink.opacity(configuration.isPressed ? 0.08 : 0)).allowsHitTesting(false) }
            } else {
                configuration.label
                    .font(.footnote.weight(.medium))
                    .padding(.horizontal, 13)
                    .frame(minHeight: Theme.pillHeight)
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay { Capsule().strokeBorder(Theme.line) }
                    .overlay { Capsule().fill(Theme.ink.opacity(configuration.isPressed ? 0.08 : 0)).allowsHitTesting(false) }
            }
        }
        // 44pt to the finger without looking taller.
        .contentShape(Rectangle().inset(by: -(Theme.hit - Theme.pillHeight) / 2))
        .chromeTextCap()
        .scaleEffect(on ? 1.08 : 1)
        .animation(.spring(duration: 0.28, bounce: 0.45), value: on)
    }
}

struct CardPress: ButtonStyle {
    var radius: CGFloat = 16
    func makeBody(configuration: Configuration) -> some View { Pressed(configuration: configuration, radius: radius, card: true) }
}

private struct Pressed: View {
    let configuration: ButtonStyleConfiguration
    let radius: CGFloat
    let card: Bool
    /// Still drawn pressed for a moment after the finger lifted.
    @State private var held = false
    @State private var lifts = 0

    var body: some View {
        let on = configuration.isPressed || held
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        configuration.label
            .background { if !card { shape.fill(on ? Theme.hover : .clear) } }
            .overlay { if card { shape.fill(Theme.ink.opacity(on ? 0.08 : 0)).allowsHitTesting(false) } }
            .contentShape(shape)
            // On at once, off with a short fade.
            .animation(on ? nil : .easeOut(duration: 0.2), value: on)
            .onChange(of: configuration.isPressed) { _, pressed in
                guard !pressed else { return }
                held = true
                lifts += 1
            }
            .task(id: lifts) {
                guard held else { return }
                try? await Task.sleep(for: PressLook.hold)
                held = false
            }
    }
}

/// The status word on a task.
struct StatusChip: View {
    let status: String
    /// A group post's status (the Mac's .g-stat): a filled pill in the status's own colour so it reads at a glance.
    /// Green Resolved with a check, blue Working, solid yellow Needs you, ink Ready.
    var filled = false

    var body: some View {
        if filled {
            // Fewer words, more icons: Working and Resolved need no word, their icon and colour say it (the word is
            // the VoiceOver label). Needs you and Ready keep theirs.
            let iconOnly = status == "working" || status == "done"
            HStack(spacing: 5) {
                if status == "done" { CentredSymbol("checkmark", size: 10, weight: .bold) }
                if !iconOnly { Text(Words.status(status)) }
                if status == "working" { WorkDots() }
            }
            .font(.caption.weight(.bold))
            .padding(.horizontal, iconOnly ? 8 : 10)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Words.status(status))
            .frame(height: 22)
            .foregroundStyle(status == "needs" ? Color(red: 0.106, green: 0.078, blue: 0.024) : status == "working" ? Theme.work : status == "done" ? Theme.add : Theme.onInk)
            .background(status == "needs" ? Theme.signal : status == "working" ? Theme.work.opacity(0.16) : status == "done" ? Theme.add.opacity(0.16) : Theme.ink, in: Capsule())
            .fixedSize()
        } else {
            HStack(spacing: 5) {
                Text(Words.status(status))
                if status == "working" { WorkDots() }
            }
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 9)
            .padding(.vertical, 3)
            .foregroundStyle(status == "needs" ? Theme.sigInk : status == "working" ? Theme.work : status == "done" ? Theme.ink2 : Theme.ink)
            .background(status == "needs" ? Theme.sigSoft : status == "done" ? Color.clear : Theme.hover, in: Capsule())
            .overlay { if status == "done" { Capsule().strokeBorder(Theme.line) } }
            .fixedSize()
        }
    }
}

/// The three dots after "Working" that ripple while it runs, like the Mac: each rises 3pt and goes from .45 to full
/// opacity and back, 1.2s ease-in-out, .15s after the one before. A fixed 18x7 box with offset and opacity only,
/// so nothing around it moves. One TimelineView, which stops when the view is off screen. Still with Reduce Motion.
struct WorkDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Grows with the text size, so the dots keep up with the number beside them.
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            HStack(alignment: .bottom, spacing: 3 * scale) {
                ForEach(0..<3, id: \.self) { i in
                    let up = reduceMotion ? 0 : Self.lift(t - Double(i) * 0.15)
                    Circle()
                        .fill(Theme.work)
                        .frame(width: 4 * scale, height: 4 * scale)
                        .offset(y: -3 * scale * up)
                        .opacity(reduceMotion ? 1 : 0.45 + 0.55 * up)
                }
            }
            .frame(width: 18 * scale, height: 7 * scale, alignment: .bottom)
        }
        .accessibilityHidden(true)
    }

    /// 0 at rest, 1 at the top: up over the first 30% of the 1.2s cycle, down by 60%, then rest.
    static func lift(_ t: Double) -> Double {
        let p = (t / 1.2).truncatingRemainder(dividingBy: 1)
        let x = (p < 0 ? p + 1 : p) / 0.3
        guard x < 2 else { return 0 }
        let s = x < 1 ? x : 2 - x
        return s * s * (3 - 2 * s)
    }
}

/// A status icon and how many tasks have it, as in the counts on a project's row in Search: every icon the same gap from its number.
struct StatusCount: View {
    let count: TaskSheetLook.Count

    var body: some View {
        HStack(spacing: 4) {
            StatusIcon(status: count.kind.raw, size: 14)
            RollingText(count.count).fontWeight(.semibold).fixedSize()
        }
    }
}

/// How much is new: a number on a soft circle, growing to a capsule (owner's pick 2026-12-30, the Mac's .nb).
struct UnreadBadge: View {
    let count: Int

    var body: some View {
        // The number's own pixels in the middle of the capsule (a "1" sits left in its digit box, digits sit high in
        // their line box).
        let words = count > 99 ? "99+" : "\(count)"
        InkCentre("badge|\(words)", evenBox: true) { RollingText(words, fixed: false).font(.caption2.weight(.semibold)) }
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 5)
            .frame(minWidth: 18, minHeight: 18)
            // Drawn, not a shape: iOS 27's glass in a top bar gives shapes a colour of its own, and the number went under.
            .background { Canvas { g, size in g.fill(Capsule().path(in: CGRect(origin: .zero, size: size)), with: .color(Theme.count)) } }
            // From 10 to 4 the badge is narrow at once, and the 0 on its way out hung over its edge.
            .clipShape(Capsule())
            .accessibilityLabel("\(count) new")
    }
}


extension View {
    /// A bar button's face where the app draws its own bar (the artifact screen): a glass circle as big as the system's
    /// back and ⋯ circles on every other screen (44pt). Plain glass, so the button keeps the touch. `fill` instead of
    /// the glass for a button that is on.
    @ViewBuilder func barCircle(_ size: CGFloat = Theme.hit, fill: Color? = nil) -> some View {
        Group {
            if let fill {
                frame(width: size, height: size).background(fill, in: Circle())
            } else if #available(iOS 26, *) {
                frame(width: size, height: size).glassEffect(.regular, in: Circle())
            } else {
                frame(width: size, height: size).background(Theme.raised, in: Circle())
            }
        }
        .frame(width: Theme.hit, height: Theme.hit)
        .contentShape(Rectangle())
    }

    /// A name in a list: one line, or two at the accessibility sizes, where one held about ten letters of it.
    func nameLines() -> some View { modifier(NameLines()) }

    /// Bars and pills around a chat stop growing at the first accessibility size: past it the title pill showed a
    /// dozen letters and the pills pushed the chat off the screen. What you read (messages, cards) keeps growing.
    func chromeTextCap() -> some View { dynamicTypeSize(...DynamicTypeSize.accessibility1) }

    /// A screen's own background. It reaches every edge, the keyboard's too, so nothing black shows
    /// beside the keyboard's rounded top corners or down the sides of the screen.
    func screenBackground() -> some View {
        background { Theme.bg.ignoresSafeArea() }
    }

    /// Disables UIKit's status-bar tap-to-scroll-to-top on the enclosing ScrollView, so tapping buttons at the top
    /// of the screen (the two lines, back, title pill, ⋯) never accidentally yanks the chat or list to the very top.
    func noScrollToTop() -> some View {
        background(ScrollsToTopOff().allowsHitTesting(false))
    }

    /// No band behind the top buttons: the content blurs and fades out toward the top, under the status bar and the
    /// floating pills, with no edge. For screens with a top bar over scrolling content: chats, tasks, groups, threads
    /// and Home.
    func topFade() -> some View {
        modifier(TopFade())
    }

    /// Behind a chat's dock (pills, queue tray, message box): the page colour down to the bottom edge, fading in a
    /// little above the top, so the chat doesn't show through the gaps between and under its parts.
    func dockBackdrop() -> some View {
        background(alignment: .top) {
            VStack(spacing: 0) {
                LinearGradient(colors: [Theme.bg.opacity(0), Theme.bg], startPoint: .top, endPoint: .bottom).frame(height: 18)
                Theme.bg
            }
            .padding(.top, -18)
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
        }
        .movesWithBox()
    }
}

/// Our own chip background for something in a toolbar. On iOS 26 the toolbar already wraps each item in a glass
/// capsule, so drawing ours too showed a pill inside a pill. There the glass is the chip; older iOS keeps ours.
private struct ToolbarChip<S: Shape>: ViewModifier {
    let shape: S
    let horizontal: CGFloat
    let vertical: CGFloat

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content
        } else {
            content
                .padding(.horizontal, horizontal)
                .padding(.vertical, vertical)
                .background(Theme.raised, in: shape)
        }
    }
}

extension View {
    func toolbarChip<S: Shape>(_ shape: S, horizontal: CGFloat, vertical: CGFloat) -> some View {
        modifier(ToolbarChip(shape: shape, horizontal: horizontal, vertical: vertical))
    }
}

/// See topFade(). Apple's own soft scroll edge effect: a progressive blur that fades out downward. Asked for by
/// name, because left on automatic, iOS 27 picks the hard style: a blurred band with a line along its bottom.
private struct TopFade: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.scrollEdgeEffectStyle(.soft, for: .top)
        } else {
            content
        }
    }
}

/// Finds the enclosing UIScrollView and turns off scrollsToTop so taps near the top toolbar never yank to the top.
private struct ScrollsToTopOff: UIViewRepresentable {
    func makeUIView(context: Context) -> Probe { Probe() }
    func updateUIView(_ view: Probe, context: Context) { view.disable() }

    final class Probe: UIView {
        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            backgroundColor = .clear
        }
        required init?(coder: NSCoder) { nil }
        override func didMoveToWindow() { super.didMoveToWindow(); disable() }
        override func layoutSubviews() { super.layoutSubviews(); disable() }
        func disable() {
            var cur = superview
            while let v = cur {
                if let sv = v as? UIScrollView {
                    if sv.scrollsToTop { sv.scrollsToTop = false }
                    return
                }
                cur = v.superview
            }
        }
    }
}

private struct NameLines: ViewModifier {
    @Environment(\.dynamicTypeSize) private var size

    func body(content: Content) -> some View {
        content
            .lineLimit(size.isAccessibilitySize ? 2 : 1)
            .padding(.vertical, size.isAccessibilitySize ? 4 : 0)
    }
}
