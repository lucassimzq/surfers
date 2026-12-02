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

    var body: some View {
        CatAvatarView(id: id, accessory: accessory, size: size, blink: blink)
    }
}

/// A project's or bot's face. `running` (Home rows: AppStore.busy, its lead or any task working) adds a green dot
/// on the bottom right, as on the Mac sidebar.
struct ProjectAvatar: View {
    let project: Project
    var size: CGFloat = 44
    /// Kept for callers from when the header's face moved; faces blink naturally now, so it changes nothing.
    var live = false
    var running = false

    var body: some View {
        AvatarView(id: project.avatarId, accessory: project.avatarAccessoryId, size: size)
            .overlay(alignment: .bottomTrailing) {
                if running { RunningDot(size: size) }
            }
    }
}

/// The green running dot, ringed in the page colour so it looks cut out of the face. Green, never yellow (Needs you).
struct RunningDot: View {
    let size: CGFloat
    var body: some View {
        let d = min(14, max(8, size * 0.22))
        Circle()
            .fill(Theme.add)
            .frame(width: d, height: d)
            .padding(max(2, d * 0.18))
            .background(Circle().fill(Theme.bg))
            .offset(x: size * 0.02, y: size * 0.02)
            .accessibilityLabel("Running")
    }
}

/// The app's own face (British Shorthair in the backwards coral cap), for tips and empty screens.
struct AppAvatar: View {
    var size: CGFloat = 36
    var body: some View {
        AvatarView(id: Avatars.appFace, size: size)
    }
}

/// Pick a cat breed (6x2 grid) and mix-and-match surfer accessory.
struct AvatarPicker: View {
    @Binding var avatar: String
    @Binding var accessory: String?

    private var activeAccessory: String {
        if let acc = accessory, Avatars.isAccessory(acc) { return acc }
        return Avatars.defaultAccessory(for: avatar)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 6), spacing: 4) {
                ForEach(Avatars.all) { face in
                    let on = face.id == avatar
                    Button {
                        withAnimation(.bouncy(duration: 0.3)) { avatar = face.id }
                    } label: {
                        AvatarView(id: face.id, accessory: accessory, size: 44, blink: false)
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

            VStack(alignment: .leading, spacing: 6) {
                Text("Accessory")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.ink3)
                    .padding(.horizontal, 4)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Avatars.accessories) { item in
                            let on = item.id == activeAccessory
                            Button {
                                withAnimation(.snappy(duration: 0.22)) { accessory = item.id }
                            } label: {
                                HStack(spacing: 5) {
                                    if item.id != "none" {
                                        AvatarView(id: avatar, accessory: item.id, size: 22, blink: false)
                                    }
                                    Text(item.name)
                                        .font(.caption.weight(on ? .semibold : .medium))
                                }
                                .padding(.vertical, 5)
                                .padding(.leading, item.id == "none" ? 11 : 6)
                                .padding(.trailing, 10)
                                .foregroundStyle(on ? Theme.onInk : Theme.ink2)
                                .background(on ? Theme.ink : Theme.bg, in: Capsule())
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(item.name)
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 2)
                }
                .sensoryFeedback(.selection, trigger: activeAccessory)
            }
        }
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
