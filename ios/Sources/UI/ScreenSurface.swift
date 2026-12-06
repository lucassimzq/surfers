import SwiftUI
import UIKit
import WebKit

/// How touches on the sandbox screen act.
enum ScreenMode: String, CaseIterable, Identifiable {
    /// Look only: pinch and drag move the view, nothing reaches the sandbox.
    case watch
    /// Tap where you want to click. Drag scrolls the page, hold shows a magnifier, two fingers move the view.
    case tap
    /// Drag moves a pointer like a laptop trackpad, tap clicks under it, two fingers scroll.
    case trackpad

    var id: String { rawValue }
    var name: String {
        switch self {
        case .watch: "Watch"
        case .tap: "Tap"
        case .trackpad: "Trackpad"
        }
    }
    var icon: String {
        switch self {
        case .watch: "eye"
        case .tap: "hand.tap"
        case .trackpad: "rectangle.and.hand.point.up.left"
        }
    }
    var hint: String {
        switch self {
        case .watch: "Pinch to zoom, drag to look around. Nothing you do reaches the sandbox."
        case .tap: "Tap to click · drag to scroll · hold for a magnifier · two fingers to zoom and move · two-finger tap to right-click"
        case .trackpad: "Drag to move the pointer · tap to click · hold, then drag to select · two fingers to scroll · pinch to zoom"
        }
    }
}

/// What SwiftUI can ask of the screen: keys, browser shortcuts, the keyboard and the zoom.
@MainActor
final class ScreenControl {
    weak var surface: ScreenSurfaceView?

    /// False when the stream isn't open (still connecting).
    @discardableResult
    func send(_ data: Data) -> Bool { surface?.send(data) ?? false }
    func back() { send(RFB.press(RFB.Key.left, with: [RFB.Key.alt])) }
    func forward() { send(RFB.press(RFB.Key.right, with: [RFB.Key.alt])) }
    func reload() { send(RFB.press(RFB.Key.f5)) }
    /// Chromium's address bar: focus it, type, Enter.
    func open(_ address: String) {
        let a = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !a.isEmpty else { return }
        send(RFB.press(UInt32(Character("l").asciiValue!), with: [RFB.Key.ctrl]) + RFB.type(a) + RFB.press(RFB.Key.enter))
    }
    func keyboard(_ on: Bool) { surface?.keyboard(on) }
    func resetZoom() { surface?.resetZoom() }
}

/// The sandbox's screen: noVNC's page through the relay, inside a zoomable view that turns touches into clicks itself.
struct ScreenSurface: UIViewRepresentable {
    let url: URL
    let api: MacAPI?
    let mode: ScreenMode
    let control: ScreenControl
    var onFrame: (ScreenFrame) -> Void = { _ in }
    var onKeyboard: (Bool) -> Void = { _ in }

    func makeUIView(context: Context) -> ScreenSurfaceView {
        let v = ScreenSurfaceView(url: url, api: api)
        control.surface = v
        v.onFrame = onFrame
        v.onKeyboard = onKeyboard
        v.mode = mode
        return v
    }

    func updateUIView(_ v: ScreenSurfaceView, context: Context) {
        control.surface = v
        v.onFrame = onFrame
        v.onKeyboard = onKeyboard
        if v.mode != mode { v.mode = mode }
        v.reloadIfBlank()
    }

    static func dismantleUIView(_ v: ScreenSurfaceView, coordinator: ()) { v.close() }
}

@MainActor
final class ScreenSurfaceView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    let url: URL
    let scroll = UIScrollView()
    /// What zooms: the page plus the trackpad pointer.
    let content = UIView()
    let web: WKWebView
    private(set) var relay: ScreenRelay?
    private let pointer = UIImageView(image: UIImage(systemName: "cursorarrow", withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .regular)))
    private let loupe = UIView()
    private var loupeShot: UIView?
    private let keys = KeyCatcher()

    var onFrame: (ScreenFrame) -> Void = { _ in }
    var onKeyboard: (Bool) -> Void = { _ in }
    var mode: ScreenMode = .watch { didSet { applyMode() } }
    private(set) var frameInfo: ScreenFrame?
    /// The trackpad pointer, in sandbox pixels.
    private var cursor: CGPoint?
    private var wheelRest = CGPoint.zero
    private var wheelAt: CGPoint = .zero
    private var holdLast: CGPoint = .zero
    private var laidOut = CGSize.zero

    private lazy var tap1 = UITapGestureRecognizer(target: self, action: #selector(onTap(_:)))
    private lazy var tap2: UITapGestureRecognizer = {
        let g = UITapGestureRecognizer(target: self, action: #selector(onRightTap(_:)))
        g.numberOfTouchesRequired = 2
        return g
    }()
    private lazy var drag1: UIPanGestureRecognizer = {
        let g = UIPanGestureRecognizer(target: self, action: #selector(onDrag(_:)))
        g.maximumNumberOfTouches = 1
        return g
    }()
    private lazy var drag2: UIPanGestureRecognizer = {
        let g = UIPanGestureRecognizer(target: self, action: #selector(onTwoFingerDrag(_:)))
        g.minimumNumberOfTouches = 2
        g.maximumNumberOfTouches = 2
        return g
    }()
    private lazy var hold: UILongPressGestureRecognizer = {
        let g = UILongPressGestureRecognizer(target: self, action: #selector(onHold(_:)))
        g.minimumPressDuration = 0.35
        return g
    }()

    init(url: URL, api: MacAPI?) {
        self.url = url
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        var relay: ScreenRelay?
        if let api {
            let r = ScreenRelay(api: api)
            relay = r
            config.setURLSchemeHandler(r, forURLScheme: ScreenRelay.scheme)
            config.userContentController.add(r, name: ScreenRelay.handler)
            config.userContentController.addUserScript(WKUserScript(source: ScreenRelay.script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            config.userContentController.addUserScript(WKUserScript(source: ScreenRelay.frameScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
        web = WKWebView(frame: .zero, configuration: config)
        self.relay = relay
        super.init(frame: .zero)
        relay?.web = web
        relay?.onFrame = { [weak self] m in self?.frameChanged(m) }

        backgroundColor = .black
        web.isOpaque = false
        web.backgroundColor = .black
        web.scrollView.backgroundColor = .black
        web.scrollView.bounces = false
        web.scrollView.isScrollEnabled = false
        // Touches never reach noVNC: this view turns them into clicks (or nothing, when watching).
        web.isUserInteractionEnabled = false

        scroll.delegate = self
        scroll.minimumZoomScale = 1
        scroll.maximumZoomScale = 6
        scroll.bouncesZoom = true
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.backgroundColor = .black
        addSubview(scroll)
        scroll.addSubview(content)
        content.addSubview(web)

        pointer.tintColor = .white
        pointer.layer.shadowColor = UIColor.black.cgColor
        pointer.layer.shadowOpacity = 0.9
        pointer.layer.shadowRadius = 1.5
        pointer.layer.shadowOffset = .zero
        pointer.layer.anchorPoint = CGPoint(x: 0.22, y: 0.12)
        pointer.isHidden = true
        content.addSubview(pointer)

        loupe.isHidden = true
        loupe.clipsToBounds = true
        loupe.backgroundColor = .black
        loupe.layer.cornerRadius = 60
        loupe.layer.borderWidth = 2
        loupe.layer.borderColor = UIColor.white.withAlphaComponent(0.85).cgColor
        loupe.frame = CGRect(x: 0, y: 0, width: 120, height: 120)
        addSubview(loupe)

        keys.send = { [weak self] d in self?.send(d) }
        keys.onChange = { [weak self] on in self?.onKeyboard(on) }
        addSubview(keys)

        for g in [tap1, tap2, drag1, drag2, hold] as [UIGestureRecognizer] {
            g.delegate = self
            scroll.addGestureRecognizer(g)
        }
        // A drag that starts still is a hold; one that moves at once is a drag.
        drag1.require(toFail: hold)
        applyMode()
        web.load(URLRequest(url: url))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func close() {
        web.configuration.userContentController.removeScriptMessageHandler(forName: ScreenRelay.handler)
        relay?.close()
        relay = nil
    }

    func reloadIfBlank() {
        if web.url == nil && !web.isLoading { web.load(URLRequest(url: url)) }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        scroll.frame = bounds
        guard bounds.size != laidOut, bounds.width > 0 else { return }
        // A new size (turning the phone, a phone-shaped screen): start again at no zoom.
        laidOut = bounds.size
        scroll.zoomScale = 1
        content.frame = CGRect(origin: .zero, size: bounds.size)
        web.frame = content.bounds
        scroll.contentSize = bounds.size
        placePointer()
    }

    // MARK: Modes and zoom

    private func applyMode() {
        let on = mode != .watch
        tap1.isEnabled = on
        tap2.isEnabled = on
        drag1.isEnabled = on
        hold.isEnabled = on
        drag2.isEnabled = mode == .trackpad
        switch mode {
        case .watch:
            scroll.panGestureRecognizer.isEnabled = true
            scroll.panGestureRecognizer.minimumNumberOfTouches = 1
        case .tap:
            scroll.panGestureRecognizer.isEnabled = true
            scroll.panGestureRecognizer.minimumNumberOfTouches = 2
        case .trackpad:
            // Two fingers scroll the page, so the zoomed view follows the pointer instead.
            scroll.panGestureRecognizer.isEnabled = false
        }
        if mode == .trackpad, cursor == nil, let f = frameInfo { cursor = CGPoint(x: f.width / 2, y: f.height / 2) }
        pointer.isHidden = mode != .trackpad || frameInfo == nil
        placePointer()
        if mode == .watch { keyboard(false) }
    }

    func resetZoom() { scroll.setZoomScale(1, animated: true) }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { content }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        // The pointer stays the same size on screen however far in you are.
        pointer.transform = CGAffineTransform(scaleX: 1 / scroll.zoomScale, y: 1 / scroll.zoomScale)
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        // Pinching while dragging the trackpad pointer is fine; everything else takes turns.
        (g === drag2 && other === scroll.pinchGestureRecognizer) || (other === drag2 && g === scroll.pinchGestureRecognizer)
    }

    // MARK: The page's screen

    private func frameChanged(_ m: [String: Any]) {
        guard let f = ScreenFrame.from(m, viewWidth: web.bounds.width) else { return }
        let resized = frameInfo.map { $0.width != f.width || $0.height != f.height } ?? true
        frameInfo = f
        if resized || cursor == nil { cursor = CGPoint(x: f.width / 2, y: f.height / 2) }
        pointer.isHidden = mode != .trackpad
        placePointer()
        onFrame(f)
    }

    private func placePointer() {
        guard let f = frameInfo, let c = cursor else { return }
        pointer.center = f.local(c)
    }

    /// Keeps the pointer in view when zoomed in.
    private func followPointer() {
        guard scroll.zoomScale > 1.01, let f = frameInfo, let c = cursor else { return }
        let p = f.local(c)
        let r = content.convert(CGRect(x: p.x - 30, y: p.y - 30, width: 60, height: 60), to: scroll)
        scroll.scrollRectToVisible(r, animated: false)
    }

    @discardableResult
    func send(_ d: Data) -> Bool { relay?.input(d) ?? false }

    private func remote(_ g: UIGestureRecognizer) -> CGPoint? {
        frameInfo?.remote(g.location(in: content))
    }

    /// Points of finger movement per sandbox pixel, on screen at the current zoom.
    private var pointsPerPx: CGFloat { scroll.zoomScale / (frameInfo?.pxPerPoint ?? 1) }

    // MARK: Gestures

    @objc private func onTap(_ g: UITapGestureRecognizer) {
        let at = mode == .trackpad ? cursor : remote(g)
        guard let at else { return }
        if send(RFB.click(x: Int(at.x), y: Int(at.y))) { tick(.light) }
    }

    @objc private func onRightTap(_ g: UITapGestureRecognizer) {
        let at = mode == .trackpad ? cursor : remote(g)
        guard let at else { return }
        if send(RFB.click(x: Int(at.x), y: Int(at.y), button: RFB.Button.right)) { tick(.medium) }
    }

    @objc private func onDrag(_ g: UIPanGestureRecognizer) {
        guard let f = frameInfo else { return }
        if mode == .trackpad {
            // Relative moves, faster when the finger is fast.
            let d = g.translation(in: self)
            g.setTranslation(.zero, in: self)
            let v = g.velocity(in: self)
            let k = ScreenMotion.gain(speed: hypot(v.x, v.y)) / pointsPerPx
            moveCursor(by: CGPoint(x: d.x * k, y: d.y * k), in: f, buttons: 0)
            return
        }
        // Tap mode: dragging scrolls the page under the finger, like on a phone.
        switch g.state {
        case .began:
            wheelRest = .zero
            wheelAt = remote(g) ?? .zero
            g.setTranslation(.zero, in: self)
        case .changed:
            let d = g.translation(in: self)
            g.setTranslation(.zero, in: self)
            let s = ScreenMotion.wheelSteps(rest: &wheelRest, delta: d, pointsPerStep: ScreenMotion.wheelPx * pointsPerPx)
            if s.dx != 0 || s.dy != 0 { send(RFB.wheel(x: Int(wheelAt.x), y: Int(wheelAt.y), dx: s.dx, dy: s.dy)) }
        default:
            break
        }
    }

    @objc private func onTwoFingerDrag(_ g: UIPanGestureRecognizer) {
        guard mode == .trackpad, let c = cursor else { return }
        if g.state == .began { wheelRest = .zero }
        let d = g.translation(in: self)
        g.setTranslation(.zero, in: self)
        let s = ScreenMotion.wheelSteps(rest: &wheelRest, delta: d, pointsPerStep: ScreenMotion.wheelPx * pointsPerPx)
        if s.dx != 0 || s.dy != 0 { send(RFB.wheel(x: Int(c.x), y: Int(c.y), dx: s.dx, dy: s.dy)) }
    }

    @objc private func onHold(_ g: UILongPressGestureRecognizer) {
        guard let f = frameInfo else { return }
        if mode == .trackpad {
            // Hold, then drag: the button stays down, to select text or drag something.
            let p = g.location(in: self)
            switch g.state {
            case .began:
                holdLast = p
                guard let c = cursor else { return }
                if send(RFB.pointer(x: Int(c.x), y: Int(c.y), buttons: RFB.Button.left)) { tick(.medium) }
            case .changed:
                let d = CGPoint(x: (p.x - holdLast.x) / pointsPerPx, y: (p.y - holdLast.y) / pointsPerPx)
                holdLast = p
                moveCursor(by: d, in: f, buttons: RFB.Button.left)
            default:
                guard let c = cursor else { return }
                send(RFB.pointer(x: Int(c.x), y: Int(c.y), buttons: 0))
            }
            return
        }
        // Tap mode: a magnifier over the finger shows exactly where the click lands when you let go.
        switch g.state {
        case .began:
            showLoupe()
            moveLoupe(g)
            tick(.light)
        case .changed:
            moveLoupe(g)
        case .ended:
            hideLoupe()
            if let at = remote(g) { send(RFB.click(x: Int(at.x), y: Int(at.y))) }
        default:
            hideLoupe()
        }
    }

    private func moveCursor(by d: CGPoint, in f: ScreenFrame, buttons: UInt8) {
        let c = cursor ?? CGPoint(x: f.width / 2, y: f.height / 2)
        let n = CGPoint(x: min(max(0, c.x + d.x), CGFloat(f.width - 1)), y: min(max(0, c.y + d.y), CGFloat(f.height - 1)))
        cursor = n
        placePointer()
        followPointer()
        send(RFB.pointer(x: Int(n.x), y: Int(n.y), buttons: buttons))
    }

    // MARK: Magnifier

    private func showLoupe() {
        loupeShot?.removeFromSuperview()
        guard let shot = content.snapshotView(afterScreenUpdates: false) else { return }
        shot.isUserInteractionEnabled = false
        loupe.addSubview(shot)
        loupeShot = shot
        let dot = UIView(frame: CGRect(x: 57, y: 57, width: 6, height: 6))
        dot.backgroundColor = .systemOrange
        dot.layer.cornerRadius = 3
        dot.tag = 7
        loupe.viewWithTag(7)?.removeFromSuperview()
        loupe.addSubview(dot)
        loupe.isHidden = false
        bringSubviewToFront(loupe)
    }

    private func moveLoupe(_ g: UIGestureRecognizer) {
        guard let shot = loupeShot else { return }
        let finger = g.location(in: self)
        // Above the finger, or below it near the top edge.
        var center = CGPoint(x: finger.x, y: finger.y - 95)
        if center.y < 60 { center.y = finger.y + 95 }
        center.x = min(max(60, center.x), max(60, bounds.width - 60))
        loupe.center = center
        // Twice as close as the screen shows it now.
        let z = max(2.5, scroll.zoomScale * 2)
        let p = g.location(in: content)
        shot.transform = .identity
        shot.frame = content.bounds
        shot.transform = CGAffineTransform(scaleX: z, y: z)
        shot.center = CGPoint(x: 60 + (content.bounds.midX - p.x) * z, y: 60 + (content.bounds.midY - p.y) * z)
    }

    private func hideLoupe() {
        loupe.isHidden = true
        loupeShot?.removeFromSuperview()
        loupeShot = nil
    }

    // MARK: Keyboard

    func keyboard(_ on: Bool) {
        if on { _ = keys.becomeFirstResponder() } else if keys.isFirstResponder { _ = keys.resignFirstResponder() }
    }

    private func tick(_ s: UIImpactFeedbackGenerator.FeedbackStyle) {
        UIImpactFeedbackGenerator(style: s).impactOccurred()
    }
}

/// Takes the iOS keyboard's typing and sends it to the sandbox as key presses, with a bar of keys the keyboard lacks.
@MainActor
final class KeyCatcher: UIView, UIKeyInput {
    var send: (Data) -> Void = { _ in }
    var onChange: (Bool) -> Void = { _ in }
    /// Ctrl for the next key, like Ctrl+C.
    private var ctrl = false { didSet { ctrlButton?.isSelected = ctrl } }
    private weak var ctrlButton: UIButton?

    var autocorrectionType: UITextAutocorrectionType = .no
    var autocapitalizationType: UITextAutocapitalizationType = .none
    var spellCheckingType: UITextSpellCheckingType = .no
    var smartQuotesType: UITextSmartQuotesType = .no
    var smartDashesType: UITextSmartDashesType = .no
    var smartInsertDeleteType: UITextSmartInsertDeleteType = .no
    var keyboardType: UIKeyboardType = .default
    var returnKeyType: UIReturnKeyType = .default

    override var canBecomeFirstResponder: Bool { true }
    var hasText: Bool { true }

    override func becomeFirstResponder() -> Bool {
        let ok = super.becomeFirstResponder()
        if ok { onChange(true) }
        return ok
    }

    override func resignFirstResponder() -> Bool {
        let ok = super.resignFirstResponder()
        if ok { onChange(false) }
        return ok
    }

    func insertText(_ text: String) {
        send(RFB.type(text, with: takeMods()))
    }

    func deleteBackward() {
        send(RFB.press(RFB.Key.backspace, with: takeMods()))
    }

    private func takeMods() -> [UInt32] {
        defer { ctrl = false }
        return ctrl ? [RFB.Key.ctrl] : []
    }

    private func press(_ k: UInt32) { send(RFB.press(k, with: takeMods())) }

    private lazy var bar: UIInputView = {
        let v = UIInputView(frame: CGRect(x: 0, y: 0, width: 320, height: 46), inputViewStyle: .keyboard)
        let row = UIStackView()
        row.axis = .horizontal
        row.distribution = .fillEqually
        row.spacing = 6
        row.translatesAutoresizingMaskIntoConstraints = false
        @MainActor func key(_ title: String?, _ icon: String?, _ label: String, _ act: @escaping @MainActor () -> Void) -> UIButton {
            var c = UIButton.Configuration.gray()
            c.title = title
            c.image = icon.flatMap { UIImage(systemName: $0) }
            c.cornerStyle = .medium
            c.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 2, bottom: 6, trailing: 2)
            c.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { a in
                var a = a
                a.font = .systemFont(ofSize: 14, weight: .medium)
                return a
            }
            let b = UIButton(configuration: c, primaryAction: UIAction { _ in act() })
            b.accessibilityLabel = label
            return b
        }
        let ctrlKey = key("ctrl", nil, "Control for the next key") { [weak self] in self?.ctrl.toggle() }
        ctrlKey.changesSelectionAsPrimaryAction = false
        ctrlKey.configurationUpdateHandler = { b in
            b.configuration?.baseBackgroundColor = b.isSelected ? .systemOrange : nil
            b.configuration?.baseForegroundColor = b.isSelected ? .white : nil
        }
        ctrlButton = ctrlKey
        for b in [
            key("esc", nil, "Escape") { [weak self] in self?.press(RFB.Key.escape) },
            key("tab", nil, "Tab") { [weak self] in self?.press(RFB.Key.tab) },
            ctrlKey,
            key(nil, "arrow.left", "Left") { [weak self] in self?.press(RFB.Key.left) },
            key(nil, "arrow.up", "Up") { [weak self] in self?.press(RFB.Key.up) },
            key(nil, "arrow.down", "Down") { [weak self] in self?.press(RFB.Key.down) },
            key(nil, "arrow.right", "Right") { [weak self] in self?.press(RFB.Key.right) },
            key(nil, "doc.on.clipboard", "Paste from this phone") { [weak self] in
                if let s = UIPasteboard.general.string, !s.isEmpty { self?.send(RFB.type(s)) }
            },
            key(nil, "keyboard.chevron.compact.down", "Hide keyboard") { [weak self] in _ = self?.resignFirstResponder() },
        ] { row.addArrangedSubview(b) }
        v.addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: v.layoutMarginsGuide.leadingAnchor),
            row.trailingAnchor.constraint(equalTo: v.layoutMarginsGuide.trailingAnchor),
            row.topAnchor.constraint(equalTo: v.topAnchor, constant: 5),
            row.bottomAnchor.constraint(equalTo: v.bottomAnchor, constant: -5),
        ])
        return v
    }()

    override var inputAccessoryView: UIView? { bar }
}
