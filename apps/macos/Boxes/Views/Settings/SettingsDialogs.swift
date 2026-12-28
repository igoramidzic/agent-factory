import SwiftUI
import WebKit

/// The dialog a settings page opened, or the panel of a skill.
@MainActor
@Observable
final class SettingsDialog: Identifiable {
  enum Kind {
    /// Without an ID a new skill.
    case skill(id: String?)
    case clearMemories
    case jira(PluginStatus)
    /// `connected`: what follows once it is, such as going on in a chat.
    case gitlab(PluginStatus, connected: () -> Void = {})
  }

  nonisolated let id = UUID()
  let kind: Kind
  /// Told of the skill once it is saved.
  let saved: (Skill) -> Void
  /// Something is being saved. It stays open until that is over.
  var busy = false

  init(_ kind: Kind, saved: @escaping (Skill) -> Void = { _ in }) {
    self.kind = kind
    self.saved = saved
  }
}

/// What the settings and signing in put over the whole window.
struct SettingsDialogLayer: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    ZStack {
      Color.clear
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .task(id: model.me?.user.id) { await model.connectAnalystQuietly() }
      if let dialog = model.settingsDialog {
        Group {
          switch dialog.kind {
          case .skill(let id): SkillFormDialog(dialog: dialog, id: id, saved: dialog.saved)
          case .clearMemories: ClearMemoriesDialog(dialog: dialog)
          case .jira(let status): JiraConnectionDialog(dialog: dialog, status: status)
          case .gitlab(let status, let connected):
            GitLabConnectionDialog(dialog: dialog, status: status, connected: connected)
          }
        }
        .id(dialog.id)
        .transition(.opacity)
      }
      if let visit = model.browser {
        BrowserPage(visit: visit).id(visit.id).transition(.opacity)
      }
    }
  }
}

private struct ClearMemoriesDialog: View {
  let dialog: SettingsDialog
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var error: String?

  var body: some View {
    let total = model.library.memories?.memories.count ?? 0
    DialogFrame(
      label: "Delete all memories?", width: 448, locked: dialog.busy,
      close: { model.settingsDialog = nil }
    ) { _ in
      VStack(alignment: .leading, spacing: 16) {
        VStack(alignment: .leading, spacing: 4) {
          Text("Delete all memories?").font(.app(16, .medium)).accessibilityAddTraits(.isHeader)
          Text(
            "\(total == 1 ? "Your one memory" : "All \(total) memories") will be deleted for good. Your chats stay as they are."
          )
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.trailing, 24)
        if let error { FailureText(error) }
        HStack(spacing: 8) {
          Spacer()
          Button("Cancel") { model.settingsDialog = nil }.buttonStyle(.app(.outline))
          Button(action: clear) { BusyLabel("Delete all", busy: dialog.busy) }
            .buttonStyle(.app(.destructive))
        }
        .disabled(dialog.busy)
      }
      .padding(16)
      .font(.app(13))
      .foregroundStyle(palette.foreground.color)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func clear() {
    guard !dialog.busy else { return }
    dialog.busy = true
    error = nil
    Task {
      do {
        try await model.library.clearMemories()
        if model.settingsDialog === dialog { model.settingsDialog = nil }
      } catch {
        self.error = errorMessage(error)
      }
      dialog.busy = false
    }
  }
}

/// Another service's page over the window. The address stays in view, so that people see whose
/// page they type a password into.
private struct BrowserPage: View {
  let visit: BrowserVisit
  @Environment(\.palette) private var palette

  var body: some View {
    DialogFrame(label: visit.title, width: 560, dismissable: false, close: visit.end) { room in
      VStack(spacing: 0) {
        VStack(alignment: .leading, spacing: 4) {
          Text(visit.title).font(.app(16, .medium)).accessibilityAddTraits(.isHeader)
          HStack(spacing: 6) {
            if visit.page?.scheme == "https" {
              Image(systemName: "lock.fill")
                .font(.system(size: 9))
                .accessibilityLabel("Encrypted connection")
            }
            Text(visit.page?.host() ?? "").font(.mono(12)).textSelection(.enabled)
            if visit.loading { Spinner(size: 10) }
          }
          .foregroundStyle(palette.mutedForeground.color)
        }
        .foregroundStyle(palette.foreground.color)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .padding(.trailing, 24)
        Hairline()
        if let problem = visit.problem {
          LoadFailure(message: problem, retry: visit.retry)
            .font(.app(14))
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else {
          WebPage(web: visit.web)
        }
      }
      .frame(height: min(room, 760))
    }
  }
}

private struct WebPage: NSViewRepresentable {
  let web: WKWebView

  func makeNSView(context: Context) -> WKWebView {
    DispatchQueue.main.async { web.window?.makeFirstResponder(web) }
    return web
  }

  func updateNSView(_ view: WKWebView, context: Context) {}
}
