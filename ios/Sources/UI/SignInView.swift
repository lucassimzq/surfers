import AuthenticationServices
import CryptoKit
import SwiftUI
import UIKit

/// What the app shows first: sign in (or join from the Mac's QR code), wait to be allowed, the notifications primer,
/// set up your Mac, then Home. Each moves on by itself.
@MainActor
struct RootView: View {
    @Environment(AppStore.self) private var store
    @Environment(Accounts.self) private var accounts: Accounts?

    @State private var opening: Bool
    private let place: AccountPlace
    private let side: Bool

    /// `place` and `side`: the account it shows, and whether you came to it from the sidebar (Accounts).
    init(place: AccountPlace = .first, side: Bool = false) {
        Opening.shared.begin()
        // Once, as the app starts: going to another account is not opening the app.
        _opening = State(initialValue: Opening.shared.on)
        self.place = place
        self.side = side
    }

    private enum Stage { case signIn, waiting, refused, notify, setUpMac, home }

    private var stage: Stage {
        let relay = store.relay
        // Joining stays on the welcome's spinner until the Mac is known.
        if !relay.signedIn || store.joining { return .signIn }
        switch relay.standing {
        case .waiting: return .waiting
        case .denied, .expired: return .refused
        case .approved:
            // Before "Now set up your Mac" too: that screen waits for "Allow this Mac?", which needs notifications.
            if store.primerDue == true { return .notify }
            return relay.mac == nil ? .setUpMac : .home
        }
    }

    var body: some View {
        Group {
            switch stage {
            case .signIn: SignInView()
            case .waiting: WaitingView()
            case .refused: RefusedView()
            case .notify: NotifyPrimerView()
            case .setUpMac: SetUpMacView()
            case .home: HomeView(place: place, open: side)
            }
        }
        // Not signed in yet, or nothing to talk to: your other account is a tap away. The sign-in has its own bar.
        .overlay(alignment: .topLeading) {
            if stage == .waiting || stage == .refused || stage == .setUpMac { BackToAccount().padding(.leading, 20) }
        }
        .animation(.easeInOut(duration: 0.25), value: stage)
        // The logo iOS showed while the app started, on its way to your chat (Opening.swift).
        .overlay { if opening { OpeningLayer(home: stage == .home) { opening = false } } }
        .modifier(ApproveHost())
        // The Mac's QR code, through the relay's page. Only surfers://join: sign-in callbacks on the same scheme belong
        // to the sign-in sheet. Already signed in, the link is ignored.
        .onOpenURL { url in
            if CatchUpLink.opens(url) { return store.wantsCatchUp = true }
            if let work = WorkLink.key(url) {
                guard let accounts else { return store.openTarget = .work(work) }
                return accounts.open(work: work, in: WorkLink.account(url))
            }
            guard let code = JoinLink.code(from: url), !store.signedIn else { return }
            store.join(code: code)
        }
    }
}

// MARK: Welcome, email and code

/// The welcome: the motto, then Apple, Google and email. Email and its code are pushed screens, so Back and the edge
/// swipe work as everywhere else.
@MainActor
struct SignInView: View {
    @Environment(AppStore.self) private var store
    @Environment(Accounts.self) private var accounts: Accounts?
    @Environment(\.colorScheme) private var scheme
    @State private var path: [Step] = []
    @State private var failed: String?
    /// The button that's working: "apple", "google" or "email".
    @State private var working: String?
    @State private var nonce = ""
    @State private var email = ""
    @State private var testCode: String?

    enum Step: Hashable { case email, code }

    var body: some View {
        let offers = store.relay.offers
        NavigationStack(path: $path) {
            VStack(spacing: 14) {
                Spacer(minLength: 20)
                Motto()
                Text(lede)
                    .font(.body)
                    .foregroundStyle(Theme.ink2)
                    .multilineTextAlignment(.center)
                    .padding(.top, 6)
                Spacer(minLength: 20)
                if let failed = failed ?? store.joinFailed {
                    Text(failed)
                        .font(.footnote)
                        .foregroundStyle(Theme.del)
                        .multilineTextAlignment(.center)
                        .accessibilityAddTraits(.updatesFrequently)
                }
                if store.joining {
                    HStack(spacing: 8) {
                        WaitMark(size: 16)
                        Text("Joining your \(Desktop.word)'s account…")
                    }
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
                    .frame(minHeight: 48)
                } else {
                    VStack(spacing: 10) {
                        if offers.contains("apple") { apple }
                        if offers.contains("google") {
                            GoogleButton(working: working == "google") { browser("google") }
                                .disabled(working != nil)
                        }
                        if offers.contains("email") {
                            WayInButton(title: "Continue with email", icon: "envelope") {
                                failed = nil
                                store.joinFailed = nil
                                path = [.email]
                            }
                            .disabled(working != nil)
                        }
                    }
                }
                Text("Using Surfers on your \(Desktop.word)? Scan the QR code in its Setup with your Camera.")
                    .font(.footnote)
                    .foregroundStyle(Theme.ink2)
                    .multilineTextAlignment(.center)
                    .padding(.top, 4)
                Text("Surfers counts sign-ups, the days you use it, your devices and app versions, and which AIs you connect. Never your chats, files or prompts.")
                    .font(.caption)
                    .foregroundStyle(Theme.ink3)
                    .multilineTextAlignment(.center)
                    .padding(.top, 6)
            }
            .padding(24)
            .frame(maxWidth: 460, maxHeight: .infinity)
            .frame(maxWidth: .infinity)
            .overlay(alignment: .topLeading) { BackToAccount().padding(.leading, 20) }
            .screenBackground()
            .navigationDestination(for: Step.self) { step in
                switch step {
                case .email: EmailStep(email: $email, testCode: $testCode) { path.append(.code) }
                // Both as bindings: what is read right here is from when the stack was made, before you typed.
                case .code: CodeStep(email: $email, testCode: $testCode) { path.removeLast() }
                }
            }
        }
        .tint(Theme.ink)
        .onAppear { if email.isEmpty { email = store.place.defaults.string(forKey: "signInEmail") ?? "" } }
        .task {
            await store.relay.loadOffers()
        }
        // The QR code was scanned while on the email or code step: back to the welcome, where the spinner shows.
        .onChange(of: store.joining) { _, now in
            if now {
                path = []
                failed = nil
            }
        }
    }

    private var lede: String {
        guard let accounts, accounts.adding != nil, let back = accounts.back else {
            return "Sign in to get started. Use the same account on your \(Desktop.word)."
        }
        return "Sign in to your other account. It has its own crew and its own computer, apart from \(accounts.name(back.id))."
    }

    /// Apple's own button and sheet (Face ID). A relay on your Mac has no Apple check, so its test sign-in stands in.
    @ViewBuilder private var apple: some View {
        if RelayLink.local {
            WayInButton(title: "Continue with Apple", icon: "apple.logo", ink: true, working: working == "apple") { browser("apple") }
                .disabled(working != nil)
        } else {
            SignInWithAppleButton(.continue) { request in
                nonce = Self.randomNonce()
                request.requestedScopes = [.fullName, .email]
                request.nonce = Self.sha256(nonce)
            } onCompletion: { result in
                switch result {
                case .success(let auth):
                    guard let cred = auth.credential as? ASAuthorizationAppleIDCredential,
                          let data = cred.identityToken, let token = String(data: data, encoding: .utf8) else {
                        failed = "Apple didn't send a sign-in. Try again."
                        return
                    }
                    let name = cred.fullName.map { PersonNameComponentsFormatter().string(from: $0) }
                    run("apple") { try await store.relay.signInWithApple(identityToken: token, nonce: nonce, name: name) }
                case .failure(let error):
                    // Closing Apple's sheet yourself isn't a failure worth a red line.
                    if (error as? ASAuthorizationError)?.code != .canceled { failed = "Sign in with Apple didn't finish. Try again." }
                }
            }
            .signInWithAppleButtonStyle(scheme == .dark ? .white : .black)
            .frame(height: 48)
            .clipShape(Capsule())
            .disabled(working != nil)
            .overlay { if working == "apple" { WaitMark().foregroundStyle(scheme == .dark ? .black : .white) } }
        }
    }

    private func browser(_ provider: String) {
        run(provider) { try await store.relay.signIn(provider: provider) }
    }

    private func run(_ which: String, _ work: @escaping () async throws -> Void) {
        working = which
        failed = nil
        store.joinFailed = nil
        Task { @MainActor in
            do {
                try await work()
            } catch {
                // Closing the sheet yourself isn't a failure worth a red line.
                if (error as? ASWebAuthenticationSessionError)?.code != .canceledLogin { failed = MacAPI.why(error) }
            }
            working = nil
        }
    }

    static func randomNonce() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return B64URL.encode(Data(bytes))
    }

    static func sha256(_ s: String) -> String {
        SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

/// "Continue with email": one field, one button. The code goes to the address; no password.
@MainActor
private struct EmailStep: View {
    @Environment(AppStore.self) private var store
    @Binding var email: String
    @Binding var testCode: String?
    let sent: () -> Void
    @State private var working = false
    @State private var failed: String?
    @FocusState private var focused: Bool

    private var looksRight: Bool {
        let e = email.trimmingCharacters(in: .whitespaces)
        return e.contains("@") && e.split(separator: "@").last?.contains(".") == true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            StepTitle(title: "Continue with email", lede: Text("We'll email you a 6-digit code. No password."))
            TextField("you@example.com", text: $email)
                .textContentType(.emailAddress)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.send)
                .focused($focused)
                .onSubmit(send)
                .padding(.horizontal, 16)
                .frame(height: 50)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            if let failed {
                Text(failed).font(.footnote).foregroundStyle(Theme.del)
            }
            Button(action: send) {
                WaitLabel("Send code", on: working)
            }
            .buttonStyle(BigInkButton())
            .disabled(!looksRight || working)
            Spacer()
        }
        .padding(24)
        .screenBackground()
        .onAppear { focused = true }
    }

    private func send() {
        guard looksRight, !working else { return }
        email = email.trimmingCharacters(in: .whitespaces).lowercased()
        working = true
        failed = nil
        Task { @MainActor in
            do {
                testCode = try await store.relay.sendCode(to: email)
                store.place.defaults.set(email, forKey: "signInEmail")
                sent()
            } catch {
                failed = MacAPI.why(error)
            }
            working = false
        }
    }
}

/// "Check your email": six boxes over one hidden field marked as a one-time code, so "From Mail" above the keyboard
/// fills it. The 6th digit signs in, with no button to press.
@MainActor
private struct CodeStep: View {
    @Environment(AppStore.self) private var store
    @Binding var email: String
    @Binding var testCode: String?
    let differentEmail: () -> Void
    @State private var code = ""
    @State private var working = false
    @State private var failed: String?
    @State private var resent = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            StepTitle(title: "Check your email", lede: Text("Enter the code we sent to **\(email)**."))
            ZStack {
                HStack(spacing: 8) {
                    ForEach(0..<6, id: \.self) { i in box(i) }
                }
                TextField("", text: $code)
                    .textContentType(.oneTimeCode)
                    .keyboardType(.numberPad)
                    .focused($focused)
                    .foregroundStyle(.clear)
                    .tint(.clear)
                    .frame(height: 56)
                    .accessibilityLabel("Code from the email, 6 digits")
                    .disabled(working)
            }
            .contentShape(Rectangle())
            .onTapGesture { focused = true }
            .onChange(of: code) { _, now in
                let digits = String(now.filter(\.isNumber).prefix(6))
                if digits != now { code = digits }
                if digits.count < 6, failed != nil, !digits.isEmpty { failed = nil }
                if digits.count == 6 { verify(digits) }
            }
            if working {
                HStack(spacing: 8) { WaitMark(size: 16); Text("Signing in…") }
                    .font(.footnote).foregroundStyle(Theme.ink2)
            } else if let failed {
                Text(failed).font(.footnote).foregroundStyle(Theme.del)
            }
            HStack(spacing: 18) {
                Button(resent ? "Sent a new code" : "Send again") { resend() }
                    .disabled(resent || working)
                Button("Use a different email", action: differentEmail)
                    .disabled(working)
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.work)
            if let testCode {
                Text("Test relay code: \(testCode)").font(.caption).foregroundStyle(Theme.ink3)
            }
            Spacer()
        }
        .padding(24)
        .screenBackground()
        .onAppear { focused = true }
    }

    private func box(_ i: Int) -> some View {
        let chars = Array(code)
        let on = focused && (i == chars.count || (i == 5 && chars.count == 6))
        return Text(i < chars.count ? String(chars[i]) : "")
            .font(.system(size: 26, weight: .semibold, design: .rounded))
            .monospacedDigit()
            .frame(maxWidth: .infinity, minHeight: 56)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous)
                    .strokeBorder(failed != nil ? Theme.del : on ? Theme.work : .clear, lineWidth: 2)
            )
            .accessibilityHidden(true)
    }

    private func verify(_ digits: String) {
        guard !working else { return }
        working = true
        failed = nil
        Task { @MainActor in
            do {
                try await store.relay.verify(email: email, code: digits)
            } catch {
                failed = MacAPI.why(error)
                code = ""
                focused = true
            }
            working = false
        }
    }

    private func resend() {
        Task { @MainActor in
            do {
                testCode = try await store.relay.sendCode(to: email)
                failed = nil
                code = ""
                resent = true
                try? await Task.sleep(for: .seconds(20))
                resent = false
            } catch {
                failed = MacAPI.why(error)
            }
        }
    }
}

private struct StepTitle: View {
    let title: String
    let lede: Text

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.title.weight(.bold))
            lede.font(.body).foregroundStyle(Theme.ink2)
        }
        .padding(.bottom, 8)
    }
}

// MARK: The motto

/// The logo bobs on a wave; under "Welcome to", "Smart Utility Robots For Everyday Routine Solutions" rises in word
/// by word, folds down to its initials and becomes "Surfers" in Pacifico, in about 2.5 seconds. With Reduce Motion it
/// starts finished. Screen readers hear the whole motto.
struct Motto: View {
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var shown = false
    @State private var folded = false
    @State private var big = false
    @State private var bob = false

    static let words = ["Smart", "Utility", "Robots", "For", "Everyday", "Routine", "Solutions"]

    var body: some View {
        VStack(spacing: 4) {
            VStack(spacing: 0) {
                AppAvatar(size: 96)
                    .rotationEffect(.degrees(bob ? -3 : 2), anchor: UnitPoint(x: 0.5, y: 0.9))
                    .offset(y: bob ? -4 : 0)
                Wave(still: still).frame(width: 150, height: 12).padding(.top, -2)
            }
            .padding(.bottom, 14)
            Text("Welcome to").font(.title2.weight(.bold))
            ZStack {
                if big {
                    Text("Surfers")
                        .font(.custom("Pacifico-Regular", size: 40, relativeTo: .largeTitle))
                        .foregroundStyle(Theme.ink)
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                } else {
                    HStack(spacing: 0) {
                        ForEach(Array(Self.words.enumerated()), id: \.offset) { i, w in
                            HStack(spacing: 0) {
                                Text(String(w.prefix(1))).fontWeight(.semibold).foregroundStyle(Theme.motto)
                                Text(String(w.dropFirst()))
                                    .fixedSize()
                                    .frame(width: folded ? 0 : nil, alignment: .leading)
                                    .clipped()
                                    .opacity(folded ? 0 : 1)
                            }
                            .padding(.horizontal, folded ? 0 : 2)
                            .opacity(shown ? 1 : 0)
                            .offset(y: shown ? 0 : 10)
                            .animation(.spring(response: 0.5, dampingFraction: 0.6).delay(0.25 + Double(i) * 0.07), value: shown)
                        }
                    }
                    .font(.system(size: 13.5))
                    .foregroundStyle(Theme.ink3)
                    .lineLimit(1)
                    .transition(.opacity)
                }
            }
            .frame(height: 64)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Welcome to Surfers: Smart Utility Robots For Everyday Routine Solutions")
        .accessibilityAddTraits(.isHeader)
        .task {
            if still {
                shown = true
                folded = true
                big = true
                return
            }
            withAnimation(.easeInOut(duration: 1.7).repeatForever(autoreverses: true)) { bob = true }
            shown = true
            try? await Task.sleep(for: .milliseconds(1500))
            withAnimation(.timingCurve(0.6, 0, 0.3, 1, duration: 0.42)) { folded = true }
            try? await Task.sleep(for: .milliseconds(550))
            withAnimation(.spring(response: 0.45, dampingFraction: 0.7)) { big = true }
        }
    }
}

/// The little wave under the logo, rolling sideways.
private struct Wave: View {
    let still: Bool

    var body: some View {
        TimelineView(.animation(paused: still)) { t in
            let shift = still ? 0 : CGFloat(t.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.6) / 2.6) * 50
            Canvas { ctx, size in
                var p = Path()
                p.move(to: CGPoint(x: -shift, y: 6))
                var x = -shift
                while x < size.width + 50 {
                    p.addQuadCurve(to: CGPoint(x: x + 25, y: 6), control: CGPoint(x: x + 12.5, y: 0))
                    p.addQuadCurve(to: CGPoint(x: x + 50, y: 6), control: CGPoint(x: x + 37.5, y: 12))
                    x += 50
                }
                ctx.stroke(p, with: .color(Theme.motto.opacity(0.55)), style: StrokeStyle(lineWidth: 2, lineCap: .round))
            }
        }
        .accessibilityHidden(true)
    }
}

// MARK: Waiting, refused, set up your Mac

/// Back to the welcome, to sign in some other way.
@MainActor
private func startOver(_ accounts: Accounts?, _ store: AppStore) async {
    if let accounts { await accounts.startOver() } else { await store.signOut() }
}

/// Signed in, but a device already on the account has to allow this iPhone. Moves on by itself once it's answered.
/// "I don't have my other device" starts a 24-hour wait your devices can still say no to (the Mac's WaitSteps).
@MainActor
struct WaitingView: View {
    @Environment(AppStore.self) private var store
    @Environment(Accounts.self) private var accounts: Accounts?
    @State var without = false
    @State private var starting = false
    @State private var failed: String?

    var body: some View {
        let number = store.relay.number ?? "--"
        VStack(spacing: 14) {
            Spacer()
            AppAvatar(size: 80)
            if let until = store.relay.waitUntil {
                title("You'll be in \(JoinWait.dayAndTime(until))")
                lede("You can close Surfers. To get in sooner, allow this iPhone on your other device. It shows this number.")
                big(number)
                TimelineView(.periodic(from: .now, by: 30)) { at in waiting(JoinWait.left(until, now: at.date)) }
                Spacer()
            } else if without {
                title("Get in without it")
                lede("We'll tell your other devices that this iPhone wants in. If none of them says no in 24 hours, it's in.")
                if let failed { Text(failed).font(.footnote).foregroundStyle(Theme.del).multilineTextAlignment(.center) }
                Spacer()
                Text("\(store.relay.account?.email == nil ? "" : "We'll email you too. ")Found your device? Allow this iPhone on it and you're in right away.")
                    .font(.footnote)
                    .foregroundStyle(Theme.ink3)
                    .multilineTextAlignment(.center)
                Button { start() } label: {
                    WaitLabel("Start the 24 hours", on: starting)
                }
                .buttonStyle(BigInkButton())
                .disabled(starting)
                Button("Back") { without = false }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.work)
                    .frame(minHeight: 44)
            } else {
                title("Allow this iPhone on your \(Desktop.word)")
                lede("Open Surfers on your \(Desktop.word), or another iPhone you use. Check it shows this number, then allow it.")
                big(number)
                waiting("Waiting for your other device…")
                Button("I don't have my other device") {
                    failed = nil
                    without = true
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.work)
                .frame(minHeight: 44)
                Spacer()
                Text("Not nearby? The request waits there for 30 minutes.")
                    .font(.footnote)
                    .foregroundStyle(Theme.ink3)
            }
            if !without || store.relay.waitUntil != nil {
                Button("Use a different account") { Task { await startOver(accounts, store) } }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.work)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
        .onAppear { store.relay.watchStanding() }
    }

    private func title(_ s: String) -> some View {
        Text(s).font(.title2.weight(.bold)).multilineTextAlignment(.center).padding(.top, 4)
    }

    private func lede(_ s: String) -> some View {
        Text(s).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
    }

    private func big(_ number: String) -> some View {
        Text(number)
            .font(.system(size: 64, weight: .bold, design: .rounded))
            .monospacedDigit()
            .padding(.vertical, 12)
            .accessibilityLabel("Number \(number.map(String.init).joined(separator: " "))")
    }

    private func waiting(_ s: String) -> some View {
        HStack(spacing: 8) {
            WaitMark(size: 16)
            Text(s)
        }
        .font(.subheadline)
        .foregroundStyle(Theme.ink2)
    }

    private func start() {
        starting = true
        failed = nil
        Task { @MainActor in
            do { try await store.relay.askToWait() } catch { failed = MacAPI.why(error) }
            starting = false
        }
    }
}

/// Words for a device getting in without your other device, as the Mac's app/src/shared/join-wait.ts.
enum JoinWait {
    /// "today at 3:40 PM", "tomorrow at 3:40 PM".
    static func dayAndTime(_ at: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        let time = at.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(at, inSameDayAs: now) { return "today at \(time)" }
        if let next = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(at, inSameDayAs: next) { return "tomorrow at \(time)" }
        return "on \(at.formatted(.dateTime.weekday(.wide))) at \(time)"
    }

    /// "23 hours left", "40 minutes left".
    static func left(_ at: Date, now: Date = Date()) -> String {
        let minutes = max(1, Int((at.timeIntervalSince(now) / 60).rounded(.up)))
        let (n, what) = minutes >= 60 ? (Int((Double(minutes) / 60).rounded()), "hour") : (minutes, "minute")
        return "\(n) \(what)\(n == 1 ? "" : "s") left"
    }

    /// The end of "If you do nothing, it gets in …". Past its time, it only has to open Surfers once.
    static func getsIn(_ until: Double, now: Date = Date()) -> String {
        let at = Date(timeIntervalSince1970: until / 1000)
        return at > now ? dayAndTime(at, now: now) : "the next time Surfers opens there"
    }
}

/// The other device said no, or nobody answered in time. Try again signs out, back to the welcome.
@MainActor
struct RefusedView: View {
    @Environment(AppStore.self) private var store
    @Environment(Accounts.self) private var accounts: Accounts?

    var body: some View {
        VStack(spacing: 14) {
            Spacer()
            AppAvatar(size: 80)
            Text("This iPhone wasn't allowed")
                .font(.title2.weight(.bold))
                .padding(.top, 4)
            Text(store.relay.standing == .expired
                ? "Nobody answered in time. Try again. If you don't have your other device, you can get in without it."
                : "Your other device said no. If that was a mistake, try again.")
                .foregroundStyle(Theme.ink2)
                .multilineTextAlignment(.center)
            Spacer()
            Button("Try again") { Task { await startOver(accounts, store) } }
                .buttonStyle(BigInkButton())
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
    }
}

/// Signed in on the iPhone first: your bots and projects run on a Mac, so that comes next. Moves on by itself once
/// the Mac signs in and you allow it (the Allow sheet opens over this screen).
@MainActor
struct SetUpMacView: View {
    @Environment(AppStore.self) private var store
    @Environment(Accounts.self) private var accounts: Accounts?

    /// Where the Mac app is downloaded.
    static let macLink = URL(string: "https://github.com/lucassimzq/surfers/releases/latest")!

    var body: some View {
        let account = store.relay.account
        VStack(spacing: 14) {
            Spacer()
            HStack(spacing: -12) {
                AvatarView(id: "calico", size: 64)
                AvatarView(id: Avatars.appFace, size: 84).zIndex(1)
                AvatarView(id: "maine-coon", size: 64)
            }
            Text("Now set up your \(Desktop.word)")
                .font(.title2.weight(.bold))
                .padding(.top, 6)
            Group {
                if let who = account?.email ?? account?.name {
                    Text("Your crew works on your \(Desktop.word). Get Surfers for Mac or Windows and sign in there as **\(who)**. You'll allow it here.")
                } else {
                    Text("Your crew works on your \(Desktop.word). Get Surfers for Mac or Windows and sign in there with the same account. You'll allow it here.")
                }
            }
            .foregroundStyle(Theme.ink2)
            .multilineTextAlignment(.center)
            HStack(spacing: 8) {
                WaitMark(size: 16)
                Text("Waiting for your \(Desktop.word)…")
            }
            .font(.subheadline)
            .foregroundStyle(Theme.ink3)
            .padding(.top, 6)
            Spacer()
            ShareLink(item: Self.macLink, subject: Text("Surfers for Mac and Windows"), message: Text("Get Surfers for Mac or Windows")) {
                Label("Send me the download link", systemImage: "square.and.arrow.up")
            }
            .buttonStyle(BigInkButton())
            HStack(spacing: 4) {
                Text("Used a different sign-in on your \(Desktop.word)?")
                Button("Sign out") { Task { await startOver(accounts, store) } }
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.work)
            }
            .font(.footnote)
            .foregroundStyle(Theme.ink3)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
        // So "Allow this Mac?" can reach you if you put the phone down while the Mac signs in. Turned on in the primer.
        .task { await AppDelegate.start() }
    }
}

// MARK: Notifications primer

/// Once, right after this iPhone is in: what notifications bring, before iOS asks. Shown only while iOS hasn't asked
/// and it wasn't answered here. Either button goes on, and it never comes back.
@MainActor
struct NotifyPrimerView: View {
    @Environment(AppStore.self) private var store
    @State private var working = false

    var body: some View {
        VStack(spacing: 14) {
            Spacer()
            AppAvatar(size: 80)
            Text("Know when your crew needs you")
                .font(.title2.weight(.bold))
                .multilineTextAlignment(.center)
                .padding(.top, 4)
            Text("A tap when a job is done or a crew member has a question.")
                .foregroundStyle(Theme.ink2)
                .multilineTextAlignment(.center)
            VStack(spacing: 10) {
                SampleNotification(title: "Done", text: "The landing page is ready for you to look at.", when: "now")
                SampleNotification(title: "Needs you", text: "A crew member has a question before going on.", when: "2m ago")
            }
            .padding(.top, 12)
            // Examples, not real notifications: one line for screen readers.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Example notifications: Done, and Needs you.")
            Spacer()
            Button(action: turnOn) {
                WaitLabel("Turn on notifications", on: working)
            }
            .buttonStyle(BigInkButton())
            .disabled(working)
            Button("Not now") { store.primerAnswered() }
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.ink2)
                .padding(.vertical, 6)
                .disabled(working)
        }
        .padding(24)
        .frame(maxWidth: 460, maxHeight: .infinity)
        .frame(maxWidth: .infinity)
        .screenBackground()
    }

    /// iOS's own question, then on, whatever the answer.
    private func turnOn() {
        working = true
        Task { @MainActor in
            await AppDelegate.start(ask: true)
            store.primerAnswered()
        }
    }
}

/// A made-up notification in the shape of iOS's: the app's logo, a title, a line and when.
private struct SampleNotification: View {
    let title: String
    let text: String
    let when: String

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            AppAvatar(size: 26)
                .frame(width: 38, height: 38)
                .background(Theme.bg, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    Spacer(minLength: 8)
                    Text(when).font(.caption).foregroundStyle(Theme.ink3)
                }
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

// MARK: Allowing a new device

/// "Allow a new Mac?": opens by itself when a device asks to join your account (once per device and run), or from a
/// tapped notification. The number is worked out on this iPhone from the device's own key.
@MainActor
struct ApproveHost: ViewModifier {
    @Environment(AppStore.self) private var store
    @State private var seen: Set<String> = []
    @State private var openId: String?

    func body(content: Content) -> some View {
        let asking = store.relay.signedIn && store.relay.standing == .approved ? store.relay.asking + store.relay.gotIn : []
        content
            .onChange(of: asking.map(Self.news), initial: true) { _, _ in pick(asking) }
            .onChange(of: store.reviewDevice) { _, _ in pick(asking) }
            .onChange(of: openId) { _, _ in pick(asking) }
            .sheet(item: Binding(
                // Answered somewhere else (the Mac), or it gave up: the sheet goes.
                get: { openId.flatMap { id in asking.first { $0.id == id } } },
                set: { openId = $0?.id }
            )) { device in
                ApproveSheet(device: device) { openId = nil }
                    .notices()
            }
    }

    /// A device that starts its 24 hours, or gets in, is news: the sheet opens for it again.
    private static func news(_ d: RelayDevice) -> String { d.id + (d.approved ? ":in" : d.waitUntil != nil ? ":wait" : "") }

    private func pick(_ devices: [RelayDevice]) {
        // What the open sheet says counts as seen, even when it changed while open.
        if let open = devices.first(where: { $0.id == openId }) { seen.insert(Self.news(open)) }
        if let want = devices.first(where: { $0.id == store.reviewDevice }) {
            store.reviewDevice = nil
            seen.insert(Self.news(want))
            openId = want.id
            return
        }
        guard !devices.contains(where: { $0.id == openId }), let next = devices.first(where: { !seen.contains(Self.news($0)) }) else { return }
        seen.insert(Self.news(next))
        openId = next.id
    }
}

@MainActor
struct ApproveSheet: View {
    @Environment(AppStore.self) private var store
    let device: RelayDevice
    let done: () -> Void
    @State private var working: Bool?
    @State private var failed: String?
    /// Grows with the text size, so large text isn't cut off (P25).
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let number = RelayLink.pairNumber(device.publicKey)
        VStack(spacing: 14) {
            Text(Self.title(device))
                .font(.title2.weight(.bold))
                .padding(.top, 28)
            HStack(spacing: 12) {
                Image(systemName: device.kind == "iphone" ? "iphone" : "laptopcomputer")
                    .font(.title2)
                    .foregroundStyle(Theme.ink2)
                    .frame(width: 40, height: 40)
                    .background(Theme.raised, in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text(device.name).font(.body.weight(.semibold))
                    Text(Self.joinLine(device)).font(.subheadline).foregroundStyle(Theme.ink2)
                }
                Spacer(minLength: 0)
            }
            .padding(14)
            .background(Theme.raised.opacity(0.6), in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
            if !device.approved {
                Text(number)
                    .font(.system(size: 52, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .accessibilityLabel("Number \(number.map(String.init).joined(separator: " "))")
            }
            Text(Self.detail(device))
                .font(.subheadline)
                .foregroundStyle(Theme.ink2)
                .multilineTextAlignment(.center)
            if let failed {
                Text(failed).font(.footnote).foregroundStyle(Theme.del).multilineTextAlignment(.center)
            }
            Spacer(minLength: 0)
            HStack(spacing: 10) {
                Button { answer(false) } label: {
                    WaitLabel(device.approved ? "Remove it" : "Don't allow", on: working == false)
                }
                .buttonStyle(BigInkButton(quiet: true))
                Button { answer(true) } label: {
                    WaitLabel(device.approved ? "It's mine" : device.waitUntil != nil ? "Allow now" : "Allow", on: working == true)
                }
                .buttonStyle(BigInkButton())
            }
            .disabled(working != nil)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 16)
        .presentationDetents([.height(470 * scale), .large])
        .presentationDragIndicator(.visible)
        .screenBackground()
    }

    static func title(_ d: RelayDevice) -> String {
        if d.approved { return "A new \(d.kindName) got in" }
        return d.waitUntil == nil ? "Allow a new \(d.kindName)?" : "A new \(d.kindName) wants in"
    }

    static func detail(_ d: RelayDevice, now: Date = Date()) -> String {
        if d.approved { return "It waited 24 hours and nobody said no. If it isn't yours, remove it now." }
        guard let until = d.waitUntil else { return "Check your \(d.kindName) shows the same number. Only allow it if it's you." }
        return "It says it doesn't have your other device. If you do nothing, it gets in \(JoinWait.getsIn(until, now: now)). Only allow it if it's you."
    }

    /// "MacBook Pro · Austin, US · just now".
    static func joinLine(_ d: RelayDevice, now: Date = Date()) -> String {
        let at = Date(timeIntervalSince1970: d.createdAt / 1000)
        let ago = now.timeIntervalSince(at) < 90 ? "just now" : RelativeDateTimeFormatter().localizedString(for: at, relativeTo: now)
        return [d.model, d.place, ago].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func answer(_ allow: Bool) {
        working = allow
        failed = nil
        Task { @MainActor in
            do {
                if device.approved {
                    if allow { store.relay.know(device) } else { try await store.relay.remove(device) }
                    store.notice = allow ? nil : "Removed \(device.name)"
                } else {
                    try await store.relay.answer(device, allow: allow)
                    store.notice = allow ? "Allowed \(device.name)" : nil
                }
                done()
            } catch {
                failed = MacAPI.why(error)
            }
            working = nil
        }
    }
}

// MARK: Buttons

/// The big full-width button on the sign-in screens: ink, or quiet grey.
struct BigInkButton: ButtonStyle {
    var quiet = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 17, weight: .semibold))
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(quiet ? Theme.raised : Theme.ink, in: Capsule())
            .foregroundStyle(quiet ? Theme.ink : Theme.onInk)
            .opacity(configuration.isPressed ? 0.75 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// "Continue with email" (and Apple on a relay on your Mac): the same shape as Apple's and Google's buttons.
private struct WayInButton: View {
    let title: String
    let icon: String
    var ink = false
    var working = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                if working { WaitMark(size: 20) } else { Image(systemName: icon).font(.system(size: 18, weight: .medium)).frame(width: 20, height: 20) }
                Text(title).font(.system(size: 16, weight: .medium))
            }
            .foregroundStyle(ink ? Theme.onInk : Theme.ink)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(ink ? Theme.ink : Theme.raised, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// Google's own "Continue with Google" button: its G, its wording and its light and dark colours, from Google's
/// branding guidelines. The text is in the system font: Roboto isn't bundled with the app.
struct GoogleButton: View {
    var working = false
    let action: () -> Void

    private static func dynamic(_ light: UInt32, _ dark: UInt32) -> Color {
        func c(_ v: UInt32) -> UIColor {
            UIColor(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
        }
        return Color(UIColor { $0.userInterfaceStyle == .dark ? c(dark) : c(light) })
    }

    private static let fill = dynamic(0xFFFFFF, 0x131314)
    private static let text = dynamic(0x1F1F1F, 0xE3E3E3)
    private static let edge = dynamic(0x747775, 0x8E918F)

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                if working {
                    WaitMark(size: 20).foregroundStyle(Theme.ink3)
                } else {
                    Image("google-g").resizable().frame(width: 20, height: 20)
                }
                Text("Continue with Google").font(.system(size: 16, weight: .medium))
            }
            .foregroundStyle(Self.text)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(Self.fill, in: Capsule())
            .overlay(Capsule().strokeBorder(Self.edge, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(working)
    }
}
