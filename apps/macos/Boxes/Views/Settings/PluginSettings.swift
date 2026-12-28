import AppKit
import SwiftUI

/// What the agent can work with outside its repositories. After the web app's
/// `components/plugins.tsx`.
struct PluginSettings: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let library = model.library
    VStack(alignment: .leading, spacing: 20) {
      if let plugins = library.plugins {
        Text("Connect a plugin, and the agent uses it when your message calls for it.")
          .foregroundStyle(palette.mutedForeground.color)
        if library.jiraFailed, plugins.contains(where: { $0.id == "jira" && $0.demo != true }) {
          NoteBox(
            "Couldn’t connect Jira. Check your permissions and try again. If you use multiple Jira sites, ask your administrator to select one.",
            destructive: true)
        }
        if plugins.isEmpty { Text("No plugins are available.") }
        ForEach(plugins) { status in
          switch status.id {
          case "gitlab": GitLabConnectionCard(status: status)
          case "jira": JiraConnectionCard(status: status)
          default: EmptyView()
          }
        }
      } else if library.pluginsError != nil {
        NoteBox(destructive: true) {
          Text("Couldn’t load plugins.")
          Button("Try again") { Task { await library.loadPlugins() } }
            .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        }
      } else {
        Rectangle()
          .fill(palette.muted.color)
          .frame(height: 128)
          .shimmer()
          .accessibilityLabel("Loading plugins")
      }
    }
    .task { await library.loadPlugins() }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification))
    { _ in Task { await library.loadPlugins() } }
    .onDisappear { library.jiraFailed = false }
  }
}

private struct JiraConnectionCard: View {
  let status: PluginStatus
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  private var demo: Bool { status.demo == true }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 16) {
        HStack(spacing: 12) {
          JiraLogo(size: 32, brand: true)
          VStack(alignment: .leading, spacing: 0) {
            Text("Jira").font(.app(14, .semibold)).accessibilityAddTraits(.isHeader)
            Text(demo ? "Demo · CODI" : "Atlassian").foregroundStyle(palette.mutedForeground.color)
          }
          Spacer(minLength: 0)
          Button(status.connected ? "Disconnect" : status.configured ? "Connect" : "Details") {
            model.library.jiraFailed = false
            model.settingsDialog = SettingsDialog(.jira(status))
          }
          .buttonStyle(.app(status.connected || !status.configured ? .outline : .primary))
        }
        if demo {
          HStack(spacing: 0) {
            Text("Search and update sample issues from chat. Changes appear on the ")
            Button {
              model.route = .jira
            } label: {
              Text("shared demo board").underline()
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isLink)
            Text(".")
          }
        } else {
          Text("Find issues, summarize discussions and update tickets from chat.")
        }
        if status.connected {
          HStack(spacing: 8) {
            Label("Connected", systemImage: "checkmark")
              .labelStyle(.compact)
              .font(.app(13, .medium))
              .foregroundStyle(palette.positive.color)
            if let site = status.site {
              Text(site).foregroundStyle(palette.mutedForeground.color).textSelection(.enabled)
            }
          }
        } else if !status.configured {
          Text("Setup required. Your administrator needs to enable Jira Cloud.")
            .foregroundStyle(palette.mutedForeground.color)
        }
      }
      .padding(16)
      if status.connected {
        Hairline()
        HStack(spacing: 12) {
          example
          Spacer(minLength: 0)
          Button {
            model.newChat(startingWith: "@Jira")
          } label: {
            HStack(spacing: 4) {
              Text("New chat")
              Image(systemName: "arrow.up.right").font(.system(size: 10, weight: .medium))
            }
          }
          .buttonStyle(.app(.primary, height: 28, fontSize: 13))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
      }
    }
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.tint(0.1), lineWidth: 1) }
  }

  /// Something to ask, ready to copy.
  private var example: some View {
    let question =
      demo ? "What’s the status of CODI-101?" : "What issues are assigned to me?"
    return HStack(spacing: 8) {
      HStack(spacing: 4) {
        JiraLogo(size: 14, brand: true)
        Text("Jira")
          .font(.app(13, .medium))
          .foregroundStyle(RGB(hex: palette.isDark ? 0x85b8ff : 0x0c66e4).color)
        Text(question)
      }
      Button {
        model.copy(question, message: "Question copied")
      } label: {
        Image(systemName: "doc.on.doc").font(.system(size: 12))
      }
      .buttonStyle(.icon(size: 28))
      .help("Copy question")
      .accessibilityLabel("Copy question")
    }
  }
}

/// Says what connecting Jira gives away, or what disconnecting it ends, before doing it.
struct JiraConnectionDialog: View {
  let dialog: SettingsDialog
  let status: PluginStatus
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var failed = false

  private var demo: Bool { status.demo == true }

  private var title: String {
    if status.connected { return demo ? "Disconnect Jira demo?" : "Disconnect Jira?" }
    return demo ? "Connect Jira demo" : "Connect Jira"
  }

  var body: some View {
    DialogFrame(
      label: title, width: 448, locked: dialog.busy, close: { model.settingsDialog = nil }
    ) { _ in
      VStack(alignment: .leading, spacing: 16) {
        JiraLogo(size: 36, brand: true)
        VStack(alignment: .leading, spacing: 4) {
          Text(title).font(.app(18, .medium)).accessibilityAddTraits(.isHeader)
          muted(summary)
        }
        if !status.connected { permissions }
        if failed {
          FailureText(
            (status.connected
              ? "Couldn’t disconnect Jira." : "Couldn’t start the Jira connection.") + " Try again."
          )
        }
        HStack(spacing: 8) {
          Spacer()
          Button("Cancel") { model.settingsDialog = nil }
            .buttonStyle(.app(.outline))
            .disabled(dialog.busy)
          Button(action: act) {
            HStack(spacing: 6) {
              Text(dialog.busy ? "Please wait…" : action)
              if !status.connected && !demo {
                Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .medium))
              }
            }
          }
          .buttonStyle(.app(status.connected ? .destructive : .primary))
          .disabled(dialog.busy || (!status.connected && !status.configured))
        }
      }
      .padding(24)
      .font(.app(13))
      .foregroundStyle(palette.foreground.color)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private var action: String {
    status.connected ? "Disconnect" : demo ? "Connect demo" : "Continue to Atlassian"
  }

  private var summary: String {
    if status.connected {
      let site = demo ? "the shared CODI board" : (status.site ?? "your Jira site")
      return
        "Chat will lose access to \(site). Your previous messages and changes to issues will stay in place."
    }
    return demo
      ? "Ask in chat about sample issues on the shared CODI board."
      : "Ask in chat about issues in your Jira Cloud account."
  }

  private var permissions: some View {
    VStack(alignment: .leading, spacing: 16) {
      Hairline()
      VStack(alignment: .leading, spacing: 12) {
        permission(
          "magnifyingglass",
          demo
            ? "Search the demo board and read issues and comments."
            : "Search projects, people, issues and comments you can access.")
        permission(
          "pencil.line", "Create or edit issues, change status and post comments after you confirm."
        )
        permission(
          "checkmark.shield",
          demo
            ? "The model can read the results. Anyone with access to the board can see your changes."
            : "Jira receives relevant details from your request. The model can read the results.")
      }
      Hairline()
      muted(
        demo
          ? "This connects only to the demo board. No Atlassian account is needed."
          : status.configured
            ? "You’ll continue to Atlassian to authorize access. You can disconnect here at any time."
            : "Ask your administrator to configure the Jira Cloud connection before you continue.")
    }
  }

  private func permission(_ icon: String, _ text: String) -> some View {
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

  private func act() {
    guard !dialog.busy else { return }
    dialog.busy = true
    failed = false
    Task {
      do {
        var page: BrowserVisit?
        if status.connected {
          try await model.disconnectJira()
        } else {
          page = try await model.connectJira(demo: demo)
        }
        dialog.busy = false
        if model.settingsDialog === dialog { model.settingsDialog = nil }
        if let page { await model.finishConnecting(page) }
      } catch {
        dialog.busy = false
        failed = true
      }
    }
  }
}
