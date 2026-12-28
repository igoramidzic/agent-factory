import SwiftUI

// The person's own GitLab account, which chats work with. After the web app's
// `components/gitlab-connection.tsx` and `components/connection-suggestion.tsx`.

private let tanuki = RGB(hex: 0xfc6d26).color

/// Where the service has no application at GitLab to connect with.
private let gitLabSetup =
  "Setup required. Your administrator needs to enable connecting GitLab."

/// GitLab among the plugins in the settings.
struct GitLabConnectionCard: View {
  let status: PluginStatus
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack(spacing: 12) {
        HostLogo(provider: "gitlab", size: 32).foregroundStyle(tanuki)
        VStack(alignment: .leading, spacing: 0) {
          Text("GitLab").font(.app(14, .semibold)).accessibilityAddTraits(.isHeader)
          Text(status.host).foregroundStyle(palette.mutedForeground.color)
        }
        Spacer(minLength: 0)
        Button(status.connected ? "Disconnect" : status.configured ? "Connect" : "Details") {
          model.settingsDialog = SettingsDialog(.gitlab(status))
        }
        .buttonStyle(.app(status.connected || !status.configured ? .outline : .primary))
      }
      Text("Ask about your projects, change their code and open merge requests from chat.")
      if status.connected {
        HStack(spacing: 8) {
          Label("Connected", systemImage: "checkmark")
            .labelStyle(.compact)
            .font(.app(13, .medium))
            .foregroundStyle(palette.positive.color)
          if let account = status.account {
            Text("@" + account)
              .foregroundStyle(palette.mutedForeground.color)
              .textSelection(.enabled)
          }
        }
      } else if !status.configured {
        Text(gitLabSetup).foregroundStyle(palette.mutedForeground.color)
      }
    }
    .padding(16)
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.tint(0.1), lineWidth: 1) }
  }
}

extension PluginStatus {
  fileprivate var host: String { site.flatMap(URL.init(string:))?.host() ?? "GitLab" }
}

/// Says what connecting GitLab gives away, or what disconnecting it ends, before doing it.
struct GitLabConnectionDialog: View {
  let dialog: SettingsDialog
  let status: PluginStatus
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var failure: String?

  private var title: String { status.connected ? "Disconnect GitLab?" : "Connect GitLab" }
  private var ready: Bool { !dialog.busy && (status.connected || status.oauth != nil) }

  var body: some View {
    DialogFrame(
      label: title, width: 448, locked: dialog.busy, close: { model.settingsDialog = nil }
    ) { _ in
      VStack(alignment: .leading, spacing: 16) {
        HostLogo(provider: "gitlab", size: 36).foregroundStyle(tanuki)
        VStack(alignment: .leading, spacing: 4) {
          Text(title).font(.app(18, .medium)).accessibilityAddTraits(.isHeader)
          muted(
            status.connected
              ? "Chat will lose access to your projects on \(status.host). Your chats, branches and merge requests will stay in place."
              : "Work in chat with the projects you can access on \(status.host).")
        }
        if !status.connected { access }
        if let failure { FailureText(failure) }
        HStack(spacing: 8) {
          Spacer()
          Button("Cancel") { model.settingsDialog = nil }
            .buttonStyle(.app(.outline))
            .disabled(dialog.busy)
          Button(action: act) {
            HStack(spacing: 6) {
              Text(
                dialog.busy
                  ? "Please wait…" : status.connected ? "Disconnect" : "Continue to GitLab")
              if !status.connected {
                Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .medium))
              }
            }
          }
          .buttonStyle(.app(status.connected ? .destructive : .primary))
          .disabled(!ready)
        }
      }
      .padding(24)
      .font(.app(13))
      .foregroundStyle(palette.foreground.color)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private var access: some View {
    VStack(alignment: .leading, spacing: 16) {
      Hairline()
      VStack(alignment: .leading, spacing: 12) {
        ability(
          "magnifyingglass", "Find projects and read their code, merge requests and pipelines.")
        ability(
          "arrow.triangle.pull",
          "Push branches, open merge requests and reply on them when you ask.")
        ability(
          "checkmark.shield", "Everything happens as you. The model can read what it looks up.")
      }
      Hairline()
      muted(
        status.oauth != nil
          ? "You’ll continue to GitLab to authorize access. You can disconnect here at any time."
          : gitLabSetup)
    }
  }

  private func ability(_ icon: String, _ text: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Image(symbol: icon).font(.system(size: 13)).frame(width: 16)
      Text(text).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
    }
  }

  private func muted(_ text: String) -> some View {
    Text(text)
      .lineSpacing(3)
      .foregroundStyle(palette.mutedForeground.color)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func close() {
    dialog.busy = false
    if model.settingsDialog === dialog { model.settingsDialog = nil }
  }

  private func act() {
    guard ready else { return }
    failure = nil
    if !status.connected {
      // GitLab's page goes over the window in place of this.
      close()
      if let oauth = status.oauth { Task { await model.authorizeGitLab(oauth) } }
      return
    }
    dialog.busy = true
    Task {
      do {
        try await model.disconnectGitLab()
        close()
      } catch {
        dialog.busy = false
        failure = "Couldn’t disconnect GitLab. Try again."
      }
    }
  }
}

extension AppModel {
  /// Lets the person agree on GitLab's page, and says how it went.
  @discardableResult
  func authorizeGitLab(_ oauth: GitLabOAuthConfig) async -> Bool {
    do {
      guard try await connectGitLab(oauth) else { return false }
      toast("GitLab connected.")
      return true
    } catch {
      toast("Couldn’t connect GitLab. " + errorMessage(error), isError: true)
      return false
    }
  }
}

/// Asks in a chat for the account that the request needs. Once it is connected, here or in the
/// settings, a message of the person's lets the agent go on.
struct GitLabSuggestion: View {
  let chat: ChatModel
  /// What is said for them once they are connected.
  let message: String
  /// Saying no would change nothing.
  let required: Bool
  let dismiss: () -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var leaving = false

  private static let no = "I don’t want to connect GitLab now."

  var body: some View {
    // Its task runs while there is nothing to show yet.
    ZStack {
      if let status = model.gitlabPlugin {
        SuggestedStep(
          declineHelp: "Says “\(Self.no)”", declining: chat.sending?.text == Self.no,
          dismissLabel: "Dismiss suggestion", busy: chat.busy || leaving,
          onDecline: status.connected || required ? nil : { say(Self.no, then: dismiss) },
          onDismiss: dismiss
        ) {
          if status.connected || status.oauth != nil {
            Button {
              act(status)
            } label: {
              HStack(spacing: 6) {
                if leaving || chat.sending?.text == message {
                  Spinner(size: 12)
                } else if !status.connected {
                  HostLogo(provider: "gitlab", size: 13)
                }
                Text(status.connected ? "Continue with GitLab" : "Connect GitLab")
              }
            }
            .buttonStyle(.app(.primary, height: 28, padding: 10, fontSize: 13))
            .disabled(chat.busy || leaving)
          } else {
            Text(gitLabSetup)
              .font(.app(13))
              .foregroundStyle(palette.mutedForeground.color)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    }
    .task { await model.library.loadPlugins() }
  }

  private func act(_ status: PluginStatus) {
    if status.connected {
      say(message)
    } else if let oauth = status.oauth {
      leaving = true
      Task {
        let connected = await model.authorizeGitLab(oauth)
        leaving = false
        if connected { say(message) }
      }
    }
  }

  private func say(_ text: String, then: (() -> Void)? = nil) {
    let outgoing = ChatModel.Outgoing(text: text, suggested: true, restates: text == message)
    Task { if await chat.send(outgoing) { then?() } }
  }
}

/// Under a list of repositories that lacks the person's own on GitLab.
struct ConnectGitLabHint: View {
  @Environment(\.palette) private var palette

  var body: some View {
    Text("Connect GitLab in Settings → Plugins to work on your projects there.")
      .font(.app(13))
      .foregroundStyle(palette.mutedForeground.color)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}
