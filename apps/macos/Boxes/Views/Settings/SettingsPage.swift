import AppKit
import SwiftUI

/// One settings page, after the web app's `pages/settings.tsx`. Its siblings are listed in the
/// sidebar.
struct SettingsPage: View {
  let section: AppModel.SettingsSection
  @Environment(\.palette) private var palette

  var body: some View {
    PageShell(title: section.title, width: 768) {
      VStack(alignment: .leading, spacing: 20) {
        Hairline()
        switch section {
        case .general: GeneralSettings()
        case .memory: MemorySettings()
        case .skills: SkillSettings()
        case .plugins: PluginSettings()
        }
      }
      .padding(.top, -12)
      .font(.app(14))
      .foregroundStyle(palette.foreground.color)
    }
  }
}

/// Who is signed in, how the app looks and what it tells, and the server it works with. The web
/// app has the first two here. The rest is only for the Mac, or sits in the web's account menu.
private struct GeneralSettings: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      row("Signed in as", top: 0) {
        VStack(alignment: .trailing, spacing: 2) {
          Text(model.user?.displayName ?? "Not signed in").font(.app(14, .medium))
          if let email = model.user?.email {
            Text(email).foregroundStyle(palette.mutedForeground.color)
          }
        }
        .textSelection(.enabled)
        if model.hasToken {
          Button("Sign out") { Task { await model.signOut() } }
            .buttonStyle(.app(.outline, height: 28, fontSize: 13))
            .padding(.leading, 8)
        }
      }
      Hairline()
      row("Theme") { ThemeSelect() }
      Hairline()
      NotificationSetting()
      Hairline()
      row("Sort chats by") {
        SelectMenu(
          id: "settings-sort", title: model.sort == "created" ? "Created" : "Last updated",
          width: 176
        ) {
          [
            .item("Last updated", checked: model.sort != "created") { model.sort = "updated" },
            .item("Created", checked: model.sort == "created") { model.sort = "created" },
          ]
        }
        .frame(width: 176)
        .accessibilityLabel("Sort chats by")
      }
      Hairline()
      row("Keyboard shortcuts") {
        Button("Show") { model.shortcutsOpen = true }
          .buttonStyle(.app(.outline))
          .help("Keyboard shortcuts (⌘/)")
      }
      Hairline()
      VStack(alignment: .leading, spacing: 16) {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
          Text("Connection").font(.app(14, .medium))
          Spacer(minLength: 0)
          Text(model.serverURL + (model.streamConnected ? "" : " · reconnecting…"))
            .foregroundStyle(palette.mutedForeground.color)
            .lineLimit(1)
            .truncationMode(.middle)
            .textSelection(.enabled)
        }
        ConnectionForm(submitTitle: "Connect", known: false)
          .frame(maxWidth: 400, alignment: .leading)
      }
      .padding(.vertical, 20)
    }
  }

  private func row(
    _ title: String, top: CGFloat = 20, @ViewBuilder control: () -> some View
  ) -> some View {
    HStack(spacing: 12) {
      Text(title)
      Spacer(minLength: 0)
      control()
    }
    .padding(.top, top)
    .padding(.bottom, 20)
  }
}

/// The theme, with a small picture of each.
private struct ThemeSelect: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    MenuButton(id: "settings-theme", placement: .below(.trailing), width: 208, entries: { entries })
    { open in
      HStack(spacing: 8) {
        ThemeSwatch(theme: model.theme)
        Text(model.theme.label).lineLimit(1)
        Spacer(minLength: 4)
        Image(systemName: "chevron.down").font(.system(size: 9, weight: .medium)).opacity(0.7)
      }
      .foregroundStyle(palette.foreground.color)
      .padding(.horizontal, 10)
      .frame(width: 208, height: 32)
      .background(
        palette.isDark ? palette.input.color.opacity(0.3) : .clear, ignoresSafeAreaEdges: [])
      .overlay {
        Rectangle().strokeBorder((open ? palette.ring : palette.input).color, lineWidth: 1)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Theme: \(model.theme.label)")
  }

  private var entries: [MenuEntry] {
    ThemeID.allCases.map { theme in
      var entry = MenuEntry.item(theme.label, checked: model.theme == theme) { model.theme = theme }
      entry.theme = theme
      return entry
    }
  }
}

/// Turns notifications on and off, and says why when it cannot. After the web app's
/// `components/notifications-menu.tsx`.
private struct NotificationSetting: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  /// Whether macOS shows them. Nil until it was asked.
  @State private var allowed: Bool?

  private var on: Bool { model.notificationsEnabled && allowed != false }

  private var note: String {
    if allowed == false {
      return "Notifications are blocked for Boxes. Allow them in System Settings, then turn them on here."
    }
    return on
      ? "You’ll be told when a task of yours finishes or fails, even with this window in the background."
      : "Get a notification when a task of yours finishes or fails, even with this window in the background."
  }

  var body: some View {
    HStack(spacing: 24) {
      VStack(alignment: .leading, spacing: 2) {
        Text("Notifications")
        Text(note)
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 0)
      if allowed == false {
        Button("System Settings…") {
          let page = "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
          if let url = URL(string: page) { NSWorkspace.shared.open(url) }
        }
        .buttonStyle(.app(.outline))
      } else {
        SquareSwitch(label: "Notifications", isOn: on) { turnOn in
          Task {
            await model.setNotifications(turnOn)
            allowed = await TaskNotices.allowed()
          }
        }
      }
    }
    .padding(.vertical, 20)
    .task { allowed = await TaskNotices.allowed() }
    // It may have been changed in System Settings since.
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification))
    { _ in Task { allowed = await TaskNotices.allowed() } }
  }
}
