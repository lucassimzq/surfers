import CoreGraphics
import Foundation

/// VNC (RFB) input the phone sends straight into the sandbox screen's stream: clicks, scrolls and keys.
/// The phone draws its own gestures, so noVNC's touch handling is never used (RFC 6143, 7.5.4 and 7.5.5).
enum RFB {
    enum Button {
        static let left: UInt8 = 1
        static let middle: UInt8 = 2
        static let right: UInt8 = 4
        static let wheelUp: UInt8 = 8
        static let wheelDown: UInt8 = 16
        static let wheelLeft: UInt8 = 32
        static let wheelRight: UInt8 = 64
    }

    /// X11 keysyms for the keys the phone's keyboard bar and browser bar press.
    enum Key {
        static let backspace: UInt32 = 0xFF08
        static let tab: UInt32 = 0xFF09
        static let enter: UInt32 = 0xFF0D
        static let escape: UInt32 = 0xFF1B
        static let left: UInt32 = 0xFF51
        static let up: UInt32 = 0xFF52
        static let right: UInt32 = 0xFF53
        static let down: UInt32 = 0xFF54
        static let f5: UInt32 = 0xFFC2
        static let shift: UInt32 = 0xFFE1
        static let ctrl: UInt32 = 0xFFE3
        static let alt: UInt32 = 0xFFE9
    }

    static func pointer(x: Int, y: Int, buttons: UInt8) -> Data {
        let x = UInt16(clamping: max(0, x)), y = UInt16(clamping: max(0, y))
        return Data([5, buttons, UInt8(x >> 8), UInt8(x & 0xFF), UInt8(y >> 8), UInt8(y & 0xFF)])
    }

    static func key(_ keysym: UInt32, down: Bool) -> Data {
        Data([4, down ? 1 : 0, 0, 0, UInt8(keysym >> 24), UInt8((keysym >> 16) & 0xFF), UInt8((keysym >> 8) & 0xFF), UInt8(keysym & 0xFF)])
    }

    /// One press and release, with modifiers held around it.
    static func press(_ keysym: UInt32, with mods: [UInt32] = []) -> Data {
        var d = Data()
        for m in mods { d += key(m, down: true) }
        d += key(keysym, down: true) + key(keysym, down: false)
        for m in mods.reversed() { d += key(m, down: false) }
        return d
    }

    /// A click (or several, for a double click) at one spot.
    static func click(x: Int, y: Int, button: UInt8 = Button.left, count: Int = 1) -> Data {
        var d = pointer(x: x, y: y, buttons: 0)
        for _ in 0..<max(1, count) { d += pointer(x: x, y: y, buttons: button) + pointer(x: x, y: y, buttons: 0) }
        return d
    }

    /// Wheel clicks at a spot. Positive dy scrolls the page down, positive dx to the right.
    static func wheel(x: Int, y: Int, dx: Int = 0, dy: Int = 0) -> Data {
        var d = pointer(x: x, y: y, buttons: 0)
        let v = dy > 0 ? Button.wheelDown : Button.wheelUp
        for _ in 0..<abs(dy) { d += pointer(x: x, y: y, buttons: v) + pointer(x: x, y: y, buttons: 0) }
        let h = dx > 0 ? Button.wheelRight : Button.wheelLeft
        for _ in 0..<abs(dx) { d += pointer(x: x, y: y, buttons: h) + pointer(x: x, y: y, buttons: 0) }
        return d
    }

    /// Typed text as key presses. New lines are Enter and tabs are Tab.
    static func type(_ text: String, with mods: [UInt32] = []) -> Data {
        var d = Data()
        for s in text.unicodeScalars {
            switch s {
            case "\n", "\r": d += press(Key.enter, with: mods)
            case "\t": d += press(Key.tab, with: mods)
            default: d += press(keysym(s), with: mods)
            }
        }
        return d
    }

    /// Latin-1 characters are their own keysym; anything else is 0x01000000 plus its code point.
    static func keysym(_ s: Unicode.Scalar) -> UInt32 {
        let v = s.value
        if (0x20...0x7E).contains(v) || (0xA0...0xFF).contains(v) { return v }
        return 0x0100_0000 | v
    }
}

/// The sandbox screen's real size, and where noVNC drew it in the page (in the web view's points).
struct ScreenFrame: Equatable {
    var width: Int
    var height: Int
    var rect: CGRect

    /// Sandbox pixels per point of the page, at no zoom.
    var pxPerPoint: CGFloat { rect.width > 0 ? CGFloat(width) / rect.width : 1 }

    /// The sandbox pixel under a point of the page, kept on the screen.
    func remote(_ p: CGPoint) -> CGPoint {
        guard rect.width > 0, rect.height > 0 else { return .zero }
        let x = (p.x - rect.minX) * CGFloat(width) / rect.width
        let y = (p.y - rect.minY) * CGFloat(height) / rect.height
        return CGPoint(x: min(max(0, x), CGFloat(width - 1)), y: min(max(0, y), CGFloat(height - 1)))
    }

    /// The point of the page that shows a sandbox pixel.
    func local(_ r: CGPoint) -> CGPoint {
        guard width > 0, height > 0 else { return .zero }
        return CGPoint(x: rect.minX + r.x * rect.width / CGFloat(width), y: rect.minY + r.y * rect.height / CGFloat(height))
    }

    /// From what the page reports: the canvas size, its box in CSS pixels, and the page width (for the CSS-to-point scale).
    static func from(_ m: [String: Any], viewWidth: CGFloat) -> ScreenFrame? {
        func num(_ k: String) -> CGFloat? { (m[k] as? NSNumber).map { CGFloat(truncating: $0) } }
        guard let w = num("w"), let h = num("h"), w > 0, h > 0, let x = num("x"), let y = num("y"), let cw = num("cw"), let ch = num("ch"), cw > 0, ch > 0 else { return nil }
        let iw = num("iw") ?? 0
        let s = iw > 0 && viewWidth > 0 ? viewWidth / iw : 1
        return ScreenFrame(width: Int(w), height: Int(h), rect: CGRect(x: x * s, y: y * s, width: cw * s, height: ch * s))
    }
}

/// How a finger on the screen turns into pointer moves and wheel clicks.
enum ScreenMotion {
    /// Trackpad speed: slow moves are precise, fast flicks cross the screen.
    static func gain(speed: CGFloat) -> CGFloat { 0.55 + min(max(speed, 0) / 900, 1.6) }

    /// Sandbox pixels one wheel click scrolls, about what Chromium does on Linux.
    static let wheelPx: CGFloat = 60

    /// Turns a finger's movement (in points) into whole wheel clicks, keeping the rest for the next move.
    /// Moving the finger up scrolls the page down, like scrolling on a phone.
    static func wheelSteps(rest: inout CGPoint, delta: CGPoint, pointsPerStep: CGFloat) -> (dx: Int, dy: Int) {
        let step = max(pointsPerStep, 6)
        rest.x += delta.x
        rest.y += delta.y
        let dy = Int(rest.y / step), dx = Int(rest.x / step)
        rest.y -= CGFloat(dy) * step
        rest.x -= CGFloat(dx) * step
        return (-dx, -dy)
    }
}
