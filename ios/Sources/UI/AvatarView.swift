import SwiftUI

// Avatars, as on the Mac: one of the 12 floating Surfers cats (no background or border),
// organic eye blinking, and mix-and-match surfer accessories (CatAvatar.swift).
// While its lead or any of its tasks works, Home shows a green dot on the face (RunningDot).

/// One floating surfer cat.
struct AvatarView: View {
    let id: String
    var accessory: String? = nil
    var size: CGFloat = 44
    var blink: Bool = true
    var asleep = false

    var body: some View {
        CatAvatarView(id: id, accessory: accessory, size: size, blink: blink, asleep: asleep)
    }
}

/// A project's or bot's face. `running` (AppStore.busy, its lead or any task working) adds a green dot
/// on the bottom right, as on the Mac sidebar.
struct ProjectAvatar: View {
    let project: Project
    var size: CGFloat = 44
    var running = false
    var asleep = false

    var body: some View {
        AvatarView(id: project.avatarId, accessory: project.avatarAccessoryId, size: size, asleep: asleep)
            .overlay(alignment: .bottomTrailing) {
                if running { RunningDot(size: size) }
            }
    }
}

/// The face at the top of a chat. It closes its eyes while your computer is asleep. Its own view, so the chat isn't
/// drawn again for it.
@MainActor
struct HeaderCat: View {
    @Environment(AppStore.self) private var store
    let project: Project
    var size: CGFloat = 28

    var body: some View { ProjectAvatar(project: project, size: size, asleep: store.reach == .down) }
}

/// The green running dot, ringed in the page colour so it looks cut out of the face. Green, never yellow (Needs you).
struct RunningDot: View {
    let size: CGFloat
    /// The ground it sits on.
    var ring = Theme.bg
    var body: some View {
        let d = min(14, max(8, size * 0.22))
        Circle()
            .fill(Theme.add)
            .frame(width: d, height: d)
            .padding(max(2, d * 0.18))
            .background(Circle().fill(ring))
            .offset(x: size * 0.02, y: size * 0.02)
            .accessibilityLabel("Running")
    }
}

/// The app's own face, for tips, sign-in and empty screens: the Surfers logo (LogoMark).
struct AppAvatar: View {
    var size: CGFloat = 36
    var body: some View {
        LogoMark(size: size)
    }
}

/// Pick a cat breed (6x2 grid).
struct AvatarPicker: View {
    @Binding var avatar: String
    @Binding var accessory: String?

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 6), spacing: 4) {
            ForEach(Avatars.all) { face in
                let on = face.id == avatar
                Button {
                    withAnimation(.bouncy(duration: 0.3)) { avatar = face.id }
                } label: {
                    AvatarView(id: face.id, size: 44, blink: false)
                        .scaleEffect(on ? 1.08 : 1)
                        .padding(5)
                        .frame(maxWidth: .infinity)
                        .background(on ? Theme.hover : Color.clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                // Without this, a tap anywhere on a form row would press every button in it.
                .buttonStyle(.borderless)
                .accessibilityLabel(face.name)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .sensoryFeedback(.selection, trigger: avatar)
    }
}

extension Color {
    /// "#rrggbb". Anything else is grey.
    init(hexString: String) {
        guard hexString.range(of: "^#[0-9a-fA-F]{6}$", options: .regularExpression) != nil, let v = UInt32(hexString.dropFirst(), radix: 16) else {
            self = .gray
            return
        }
        self.init(hex: v)
    }
}

// Kept out of Avatars.swift so the notification extension can build that file without the app's Project type.
extension Project {
    /// Its face: the one it picked, or one from its id.
    var avatarId: String { Avatars.isFace(avatar) ? avatar! : Avatars.fromId(id) }
    /// Kept for compatibility; cats render without accessories.
    var avatarAccessoryId: String {
        if let acc = avatarAccessory, Avatars.isAccessory(acc) { return acc }
        return Avatars.defaultAccessory(for: avatarId)
    }
    /// Thinking while its lead works.
    var avatarMood: String { leadBusy ? "thinking" : "idle" }
}
