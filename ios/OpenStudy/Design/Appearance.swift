import SwiftUI
import UIKit

/// Light or dark (spec 17.2, 41). The app opens light, even on an iPhone in dark mode (Info.plist
/// `UIUserInterfaceStyle` is Light); dark is a choice in Settings, kept on this device under the web's key.
enum Appearance {
    static let key = "openstudy.theme"

    static func style(_ theme: String) -> UIUserInterfaceStyle { theme == "dark" ? .dark : .light }

    /// Every window of the app, so sheets, alerts, pickers and full-screen covers follow the choice too.
    @MainActor static func apply(_ theme: String) {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows { window.overrideUserInterfaceStyle = style(theme) }
        }
    }
}
