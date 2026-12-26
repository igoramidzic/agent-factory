import AppKit
import SwiftUI

/// The window's content: the theme, the page for the current state, and whatever floats above.
struct RootView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let theme = model.activeTheme
    let palette = theme.palette(systemDark: scheme == .dark)
    ZStack {
      palette.background.color.ignoresSafeArea()
      switch model.phase {
      case .loading:
        VStack(spacing: 14) {
          BrandMark(size: 28)
          Spinner(size: 14).foregroundStyle(palette.mutedForeground.color)
        }
      case .signedOut:
        SignInView()
      case .unreachable(let message):
        SignInView(message: message)
      case .ready:
        ShellView()
      }

      if !model.dialogOpen { FloatingLayer() }
      if model.palette != nil {
        CommandPalette().transition(.opacity)
      }
      if model.shortcutsOpen {
        ShortcutsView().transition(.opacity)
      }
      if model.changelogOpen { ChangelogView().transition(.opacity) }
      if let editor = model.projectEditor {
        ProjectEditorView(editor: editor).id(editor.id).transition(.opacity)
      }
      if let id = model.sharing { ShareChatView(id: id).id(id).transition(.opacity) }
      if let sharing = model.sharingFeedback {
        ShareFeedbackView(sharing: sharing).transition(.opacity)
      }
      if let task = model.deleting { DeleteChatView(task: task).transition(.opacity) }
      SettingsDialogLayer()
      if let jira = model.jiraDialog { JiraDialog(jira: jira).transition(.opacity) }
      if let dialog = model.panelDialog {
        PanelDialogView(dialog: dialog).id(dialog.id).transition(.opacity)
      }
      if let preview = model.filePreview {
        FilePreviewView(preview: preview) { model.filePreview = nil }
          .id(preview.id).transition(.opacity)
      }
      // A dialog can open a menu of its own.
      if model.dialogOpen { FloatingLayer() }
      ToastStack()
    }
    .ignoresSafeArea()
    .coordinateSpace(.named(Floating.space))
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { model.windowWidth = $0 }
    // While something covers the page, the message box gives up the keyboard and cannot take
    // it back. It gets it again when the page is clear.
    .onChange(of: model.composerLocked, initial: true) { _, locked in
      MessageTextView.locked = locked
      if locked {
        for window in NSApp.windows where window.firstResponder is MessageTextView {
          window.makeFirstResponder(nil)
        }
      } else {
        model.focusComposer += 1
      }
    }
    .animation(.quick, value: model.palette != nil)
    .animation(.quick, value: model.shortcutsOpen)
    .animation(.quick, value: model.dialogOpen)
    .environment(\.palette, palette)
    .environment(\.openURL, OpenURLAction { model.follow($0) })
    .preferredColorScheme(theme == .system ? nil : (palette.isDark ? .dark : .light))
    .background(WindowConfigurator(model: model))
    .focusedSceneValue(\.menuState, model.menuState)
    .frame(minWidth: 720, minHeight: 480)
    .task {
      #if DEBUG
        DebugSnapshot.runIfAsked(model)
        DebugSelfTest.runIfAsked(model)
      #endif
      await model.connect()
    }
  }
}

/// Sidebar beside the page for the current route.
private struct ShellView: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    HStack(spacing: 0) {
      // Always there, and slid out of view when hidden: a sidebar that is put together again
      // each time it is shown costs the slide its first frames.
      let collapsed = model.sidebarCollapsed
      Color.clear
        .wholeWidth(collapsed ? 0 : Layout.sidebarWidth)
        .overlay(alignment: .trailing) {
          SidebarView().frame(width: Layout.sidebarWidth)
        }
        .clipped()
        .reachable(!collapsed)
        .accessibilityHidden(collapsed)
      Group {
        switch model.route {
        case .newChat:
          NewChatView()
        case .chat(let id):
          ChatView(chat: model.chat(id)).id(id)
        case .projects: ProjectsPage()
        case .reviews(let key): ReviewsPage(key: key)
        case .jira: JiraPage()
        case .settings(let section): SettingsPage(section: section).id(section)
        case .shared(let token): SharedChatPage(token: token).id(token)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .clipped()
    .overlay(alignment: .topLeading) { BrandBar() }
  }
}

/// Asks before a chat is gone for good.
private struct DeleteChatView: View {
  let task: TaskDto
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    DialogShell(title: "Delete this chat?", width: 420, close: { model.deleting = nil }) {
      Text("“\(task.title)” and everything in it will be gone. This cannot be undone.")
        .font(.app(14))
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    } footer: {
      Button("Cancel") { model.deleting = nil }.buttonStyle(.app(.ghost))
      Button("Delete chat") {
        model.deleting = nil
        Task { await model.delete(task) }
      }
      .buttonStyle(.app(.destructive))
    }
  }
}

/// Short notices in the corner, like the web app's toasts.
private struct ToastStack: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .trailing, spacing: 8) {
      ForEach(model.toasts.shown) { toast in
        HStack(spacing: 12) {
          if toast.busy {
            Spinner(size: 13).foregroundStyle(palette.mutedForeground.color)
          } else if toast.isError {
            Image(systemName: "exclamationmark.circle")
              .font(.system(size: 13))
              .foregroundStyle(palette.negative.color)
          }
          Text(toast.message)
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            .fixedSize(horizontal: false, vertical: true)
          if let title = toast.actionTitle {
            Button {
              toast.action?()
            } label: {
              HStack(spacing: 6) {
                Text(title)
                if let shortcut = toast.shortcut {
                  Text(shortcut)
                    .font(.app(12))
                    .foregroundStyle(palette.mutedForeground.color)
                }
              }
            }
            .buttonStyle(.app(.secondary, height: 26, padding: 8, fontSize: 13))
          }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: 380, alignment: .leading)
        .floatingPanel()
        .contentShape(Rectangle())
        .onTapGesture { model.toasts.dismiss(toast.id) }
        .transition(.opacity.combined(with: .offset(y: 8)))
      }
    }
    .padding(16)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
    .animation(.panel, value: model.toasts.shown.map(\.id))
    .allowsHitTesting(!model.toasts.shown.isEmpty)
  }
}

/// Lets the page run under the title bar, with the window buttons centred in a taller strip.
private struct WindowConfigurator: NSViewRepresentable {
  let model: AppModel

  func makeCoordinator() -> Coordinator { Coordinator(model: model) }

  func makeNSView(context: Context) -> NSView {
    let view = NSView()
    let coordinator = context.coordinator
    DispatchQueue.main.async { coordinator.attach(view.window) }
    return view
  }

  func updateNSView(_ view: NSView, context: Context) {
    let coordinator = context.coordinator
    DispatchQueue.main.async { coordinator.attach(view.window) }
  }

  @MainActor
  final class Coordinator {
    private let model: AppModel
    private weak var window: NSWindow?
    private var observers: [NSObjectProtocol] = []
    private var keys: Any?

    init(model: AppModel) {
      self.model = model
    }

    func attach(_ window: NSWindow?) {
      guard let window, self.window !== window else { return }
      self.window = window
      window.titlebarAppearsTransparent = true
      window.titleVisibility = .hidden
      window.styleMask.insert(.fullSizeContentView)
      // An empty unified toolbar is what makes the title bar tall enough for our header.
      let toolbar = NSToolbar(identifier: "main")
      window.toolbar = toolbar
      window.titlebarSeparatorStyle = .none
      window.toolbarStyle = .unified
      window.isMovableByWindowBackground = false
      if !Storage.scripted { window.setFrameAutosaveName("main") }

      let names = [
        NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification,
        NSWindow.didResizeNotification,
      ]
      for name in names {
        observers.append(
          NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) {
            [weak self] _ in
            MainActor.assumeIsolated { self?.measure() }
          })
      }
      // Shortcuts are run here, as the key goes down, rather than left to the menu bar.
      keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
        let handled = MainActor.assumeIsolated {
          guard let self, event.window === self.window else { return false }
          return KeyCommands.handle(event, model: self.model)
        }
        return handled ? nil : event
      }
      measure()
    }

    /// The page draws its own header where the title bar is, so the title bar must not count
    /// as an area to keep clear, and the header must start past the window's buttons.
    private func measure() {
      guard let window, let content = window.contentView else { return }
      let titleBar = max(0, content.frame.maxY - window.contentLayoutRect.maxY)
      if abs(content.additionalSafeAreaInsets.top + titleBar) > 0.5 {
        content.additionalSafeAreaInsets.top = -titleBar
      }
      let fullScreen = window.styleMask.contains(.fullScreen)
      let buttons = window.standardWindowButton(.zoomButton).map { $0.convert($0.bounds, to: nil).maxX }
      let inset: CGFloat = fullScreen ? 16 : (buttons ?? 68) + 14
      if abs(model.titleInset - inset) > 0.5 { model.titleInset = inset }
    }
  }
}
