import Intents
import SwiftUI
import UserNotifications

/// Communication notifications: a push from a crew member shows as a message from them, with their cat as the big
/// face on the left and the app icon as a small badge (Apple's INSendMessageIntent style, as in messaging apps).
/// Needs the communication entitlement on the app and INSendMessageIntent in NSUserActivityTypes (app) and
/// IntentsSupported (this extension). If anything here fails, the plain notification shows as before.
enum SenderStyle {
    /// Pixel size of the face. iOS draws it at about 40pt, so 3x of that is plenty.
    static let facePixels: CGFloat = 180

    /// The crew member's cat on a round paper tile, as PNG. The cats have no background of their own, and a bare cat
    /// gets lost on a dark Lock Screen.
    @MainActor
    static func face(_ avatar: String, conversation: String) -> Data? {
        let id = Avatars.isFace(avatar) ? avatar : Avatars.fromId(conversation)
        let pt: CGFloat = 60
        let tile = ZStack {
            Circle().fill(Color(hex: 0xF3F0E9))
            CatAvatarView(id: id, size: pt * 0.8, blink: false)
        }
        .frame(width: pt, height: pt)
        let renderer = ImageRenderer(content: tile)
        renderer.scale = facePixels / pt
        return renderer.uiImage?.pngData()
    }

    /// The notification as a message from `sender` in the conversation `conversation` (the bot's chat), or nil when
    /// iOS won't take it (entitlement missing, Siri learning off for Surfers, and so on).
    static func message(_ content: UNNotificationContent, from sender: Push.Sender, conversation: String, face: Data?) async -> UNNotificationContent? {
        let image = face.map { INImage(imageData: $0) }
        let person = INPerson(
            personHandle: INPersonHandle(value: "surfers-crew:" + conversation, type: .unknown),
            nameComponents: nil,
            displayName: sender.name,
            image: image,
            contactIdentifier: nil,
            customIdentifier: conversation
        )
        let intent = INSendMessageIntent(
            recipients: nil,
            outgoingMessageType: .outgoingMessageText,
            content: content.body,
            speakableGroupName: nil,
            conversationIdentifier: conversation,
            serviceName: nil,
            sender: person,
            attachments: nil
        )
        if let image { intent.setImage(image, forParameterNamed: \.sender) }
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        do {
            try await interaction.donate()
            return try content.updating(from: intent)
        } catch {
            return nil
        }
    }
}
