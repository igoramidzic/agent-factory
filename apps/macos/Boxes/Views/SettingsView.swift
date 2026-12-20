import SwiftUI

/// The server address and token, shared by the sign-in page and Settings.
struct ConnectionForm: View {
  var submitTitle = "Continue"
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var server = ""
  @State private var token = ""
  @State private var busy = false
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      field("Server") {
        TextField("http://127.0.0.1:8080", text: $server)
          .textFieldStyle(.plain)
          .font(.mono(13))
          .autocorrectionDisabled()
      }
      field("Token") {
        SecureField("API token or GitLab access token", text: $token)
          .textFieldStyle(.plain)
          .font(.app(14))
      }
      Text("A server on this Mac that uses local sign-in needs no token.")
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
      if let error {
        Label(error, systemImage: "exclamationmark.circle")
          .font(.app(13))
          .foregroundStyle(palette.negative.color)
          .fixedSize(horizontal: false, vertical: true)
      }
      HStack {
        Spacer()
        Button {
          submit()
        } label: {
          HStack(spacing: 6) {
            if busy { Spinner(size: 12) }
            Text(submitTitle)
          }
        }
        .buttonStyle(.app(.primary, height: 32, padding: 14))
        .keyboardShortcut(.defaultAction)
        .disabled(busy || server.trimmingCharacters(in: .whitespaces).isEmpty)
      }
    }
    .onAppear { server = model.serverURL }
    .onSubmit { submit() }
  }

  private func submit() {
    guard !busy else { return }
    busy = true
    error = nil
    Task {
      error = await model.signIn(server: server, token: token)
      if error == nil { token = "" }
      busy = false
    }
  }

  private func field(_ label: String, @ViewBuilder content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      Text(label).font(.app(13, .medium)).foregroundStyle(palette.foreground.color)
      content()
        .foregroundStyle(palette.foreground.color)
        .padding(.horizontal, 10)
        .frame(height: 34)
        .background(palette.card.color, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
    }
  }
}

struct SignInView: View {
  var message: String?
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(spacing: 20) {
      BrandMark(size: 36)
      Text("Boxes")
        .font(.app(22, .semibold))
        .tracking(-0.4)
        .foregroundStyle(palette.foreground.color)
      if let message {
        Text(message)
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
          .multilineTextAlignment(.center)
      }
      ConnectionForm()
        .padding(20)
        .background(palette.card.color, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
    }
    .frame(width: 380)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }
}

/// The Settings window (⌘,): where to connect, how it looks, and the shortcut list.
struct SettingsView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let palette = model.activeTheme.palette(systemDark: scheme == .dark)
    TabView {
      Tab("General", systemImage: "gearshape") {
        GeneralSettings()
      }
      Tab("Appearance", systemImage: "paintpalette") {
        AppearanceSettings()
      }
      Tab("Shortcuts", systemImage: "keyboard") {
        ScrollView { ShortcutList().padding(24) }
          .background(palette.background.color, ignoresSafeAreaEdges: [])
      }
    }
    .frame(width: 560, height: 480)
    .environment(\.palette, palette)
    .preferredColorScheme(model.activeTheme == .system ? nil : (palette.isDark ? .dark : .light))
  }
}

private struct GeneralSettings: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        section("Account") {
          HStack(spacing: 10) {
            Text(Format.initials(model.user?.displayName ?? "?"))
              .font(.app(12, .medium))
              .frame(width: 32, height: 32)
              .background(palette.card.color, ignoresSafeAreaEdges: [])
              .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
            VStack(alignment: .leading, spacing: 2) {
              Text(model.user?.displayName ?? "Not signed in").font(.app(14, .medium))
              Text(status).font(.app(12)).foregroundStyle(palette.mutedForeground.color)
            }
            Spacer()
            if model.hasToken {
              Button("Sign Out") { Task { await model.signOut() } }
                .buttonStyle(.app(.outline, height: 28, fontSize: 13))
            }
          }
          .foregroundStyle(palette.foreground.color)
        }
        section("Connection") {
          ConnectionForm(submitTitle: "Connect")
        }
        section("Notifications") {
          HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
              Text("Tell me when a chat finishes or needs an answer")
                .font(.app(14))
                .foregroundStyle(palette.foreground.color)
              Text("Only for chats you are not looking at.")
                .font(.app(12))
                .foregroundStyle(palette.mutedForeground.color)
            }
            Spacer()
            Toggle(
              "Notifications",
              isOn: Binding(
                get: { model.notificationsEnabled },
                set: { enabled in Task { await model.setNotifications(enabled) } })
            )
            .toggleStyle(.switch)
            .labelsHidden()
          }
        }
      }
      .padding(24)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }

  private var status: String {
    switch model.phase {
    case .ready: (model.user?.email ?? "") + (model.streamConnected ? "" : " · reconnecting…")
    case .loading: "Connecting…"
    case .signedOut: "Signed out"
    case .unreachable(let message): message
    }
  }

  private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(title).font(.app(12, .medium)).foregroundStyle(palette.mutedForeground.color)
      content()
    }
  }
}

private struct AppearanceSettings: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    ScrollView {
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 170), spacing: 8)], spacing: 8) {
        ForEach(ThemeID.allCases) { theme in
          let selected = model.theme == theme
          Button {
            model.theme = theme
          } label: {
            // The same swatch the theme list in search and the account menu show.
            HStack(spacing: 10) {
              ThemeSwatch(theme: theme)
              Text(theme.label)
                .font(.app(13, selected ? .medium : .regular))
                .foregroundStyle(palette.foreground.color)
                .lineLimit(1)
              Spacer(minLength: 4)
              if selected {
                Image(systemName: "checkmark")
                  .font(.system(size: 11, weight: .medium))
                  .foregroundStyle(palette.foreground.color)
              }
            }
            .padding(.horizontal, 10)
            .frame(height: 40)
            .background(palette.card.color, ignoresSafeAreaEdges: [])
            .overlay {
              Rectangle().strokeBorder(
                (selected ? palette.primary : palette.border).color, lineWidth: 1)
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
      .padding(24)
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }
}
