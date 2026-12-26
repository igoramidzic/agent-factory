import AppKit
import SwiftUI

/// The parts of the app's state that decide which commands apply.
struct MenuState: Equatable {
  struct Entry: Equatable, Identifiable {
    var id: String
    var title: String
  }

  var ready = false
  var chatOpen = false
  var live = false
  var canArchive = false
  var sidebarCollapsed = false
  var detailsOpen = false
  var panelOpen = false
  var chats: [Entry] = []
}

extension FocusedValues {
  @Entry var menuState: MenuState?
}

/// A command with a keyboard shortcut, defined once. The menu bar lists it and the key handler
/// runs it, so the two cannot disagree about what a key does.
enum AppCommand: CaseIterable {
  case newChat, search
  case toggleSidebar, toggleDetails, togglePanel, changeTheme, refresh
  case focusMessage, chooseModel, chooseProject, stop, jumpToLatest, copyMarkdown, archive
  case nextChat, previousChat
  case settings
  case shortcuts

  var key: KeyEquivalent {
    switch self {
    case .newChat: "n"
    case .search: "k"
    case .toggleSidebar: "s"
    case .toggleDetails: "i"
    case .togglePanel: "b"
    case .changeTheme: "t"
    case .refresh: "r"
    case .focusMessage: "l"
    case .chooseModel: "m"
    case .chooseProject: "o"
    case .stop: "."
    case .jumpToLatest: "j"
    case .copyMarkdown: "c"
    case .archive: "a"
    case .nextChat: .downArrow
    case .previousChat: .upArrow
    case .settings: ","
    case .shortcuts: "/"
    }
  }

  var modifiers: EventModifiers {
    switch self {
    case .toggleSidebar: [.control, .command]
    case .changeTheme, .chooseModel, .chooseProject, .copyMarkdown, .archive:
      [.shift, .command]
    case .nextChat, .previousChat, .togglePanel: [.option, .command]
    default: .command
    }
  }

  func title(_ state: MenuState) -> String {
    switch self {
    case .newChat: "New Chat"
    case .search: "Search…"
    case .toggleSidebar: state.sidebarCollapsed ? "Show Sidebar" : "Hide Sidebar"
    case .toggleDetails: state.detailsOpen ? "Hide Details" : "Show Details"
    case .togglePanel: state.panelOpen ? "Hide Side Panel" : "Show Side Panel"
    case .changeTheme: "Change Theme…"
    case .refresh: "Refresh"
    case .focusMessage: "Focus Message Box"
    case .chooseModel: "Choose Model…"
    case .chooseProject: "Choose Project…"
    case .stop: "Stop"
    case .jumpToLatest: "Jump to Latest"
    case .copyMarkdown: "Copy as Markdown"
    case .archive: "Archive"
    case .nextChat: "Next Chat"
    case .previousChat: "Previous Chat"
    case .settings: "Settings…"
    case .shortcuts: "Keyboard Shortcuts"
    }
  }

  func isEnabled(_ state: MenuState) -> Bool {
    switch self {
    case .changeTheme, .shortcuts: true
    case .toggleDetails, .togglePanel, .jumpToLatest, .copyMarkdown: state.chatOpen
    case .chooseProject: state.ready && !state.chatOpen
    case .stop: state.live
    case .archive: state.canArchive
    case .nextChat, .previousChat: !state.chats.isEmpty
    default: state.ready
    }
  }

  @MainActor
  func perform(_ model: AppModel) {
    // Anything but the two commands that open the search box closes it.
    if self != .search && self != .changeTheme { model.palette = nil }
    // The commands that open a popover close it again themselves.
    if ![.chooseModel, .chooseProject, .toggleDetails].contains(self) {
      model.floating.dismiss()
    }
    switch self {
    case .newChat: model.newChat()
    case .search: model.palette = model.palette == nil ? .commands : nil
    case .toggleSidebar: withAnimation(.panel) { model.sidebarCollapsed.toggle() }
    case .toggleDetails: model.toggleDetails()
    case .togglePanel: model.togglePanel()
    case .changeTheme: model.palette = .themes
    case .refresh: Task { await model.refresh() }
    case .focusMessage: model.focusComposer += 1
    case .chooseModel:
      model.projectPickerOpen = false
      if model.hasModelPicker { model.modelPickerOpen.toggle() }
    case .chooseProject:
      model.modelPickerOpen = false
      if model.hasProjectPicker { model.projectPickerOpen.toggle() }
    case .stop: Task { await model.currentChat?.cancel() }
    case .jumpToLatest: model.jumpToLatest += 1
    case .copyMarkdown:
      if let chat = model.currentChat {
        model.copy(chat.markdown(), message: "Chat copied as Markdown")
      }
    case .archive:
      if let task = model.currentChat?.task { Task { await model.archive(task) } }
    case .nextChat: model.step(1)
    case .previousChat: model.step(-1)
    case .settings: model.openSettings()
    case .shortcuts: model.shortcutsOpen.toggle()
    }
  }
}

/// Runs a command's shortcut the moment the key goes down in the main window.
///
/// The menu bar would do this too, but it learns which commands apply a beat after the app's
/// state changes, and a key pressed in that beat is dropped. Here the state is read as it is.
@MainActor
enum KeyCommands {
  /// Returns whether the key was a shortcut that applied. It has then been carried out, unless
  /// the key is being held down: only walking through chats repeats, so that a held shortcut
  /// can never archive, stop or toggle more than once.
  static func handle(_ event: NSEvent, model: AppModel) -> Bool {
    // An open menu or popover has the keyboard first.
    if model.floating.handle(event) { return true }
    let held = event.modifierFlags.intersection([.command, .shift, .option, .control])
    if event.keyCode == 53, held.isEmpty {
      let typing = event.window?.firstResponder is MessageTextView
      return model.escape(typing: typing)
    }
    guard held.contains(.command) || held.contains(.control) else { return false }
    // A dialog keeps the keyboard to itself.
    if model.dialogOpen { return false }
    let state = model.menuState
    let first = !event.isARepeat

    // ⌘Z takes back the last thing done, unless something was typed since.
    if first, held == .command, event.charactersIgnoringModifiers == "z",
      model.toasts.undoLatest(typing: event.window?.firstResponder is NSText)
    {
      return true
    }

    // ⌃⇥ and ⌃⇧⇥ walk the chats, as they walk tabs elsewhere.
    if event.keyCode == 48, held == .control || held == [.control, .shift] {
      guard !state.chats.isEmpty else { return false }
      model.step(held.contains(.shift) ? -1 : 1)
      return true
    }
    guard let typed = event.charactersIgnoringModifiers?.lowercased().first else { return false }

    // ⌘1 to ⌘9 open the chat at that place in the sidebar.
    if held == .command, let number = typed.wholeNumberValue, (1...9).contains(number) {
      guard state.ready, number <= model.orderedChats.count else { return false }
      if first {
        model.palette = nil
        model.openChat(at: number - 1)
      }
      return true
    }

    for command in AppCommand.allCases
    where command.key.character == typed && flags(command.modifiers) == held {
      // A held key is swallowed even once its command no longer applies, so that the menu
      // bar does not get a second go at it.
      guard command.isEnabled(state) else { return !first }
      if first || command == .nextChat || command == .previousChat { command.perform(model) }
      return true
    }
    return false
  }

  private static func flags(_ modifiers: EventModifiers) -> NSEvent.ModifierFlags {
    var flags: NSEvent.ModifierFlags = []
    if modifiers.contains(.command) { flags.insert(.command) }
    if modifiers.contains(.shift) { flags.insert(.shift) }
    if modifiers.contains(.option) { flags.insert(.option) }
    if modifiers.contains(.control) { flags.insert(.control) }
    return flags
  }
}

/// The menu bar. ⌘/ lists every shortcut.
struct AppCommands: Commands {
  let model: AppModel
  @FocusedValue(\.menuState) private var published

  var body: some Commands {
    let state = published ?? MenuState()

    CommandGroup(replacing: .appSettings) {
      item(.settings, state)
    }
    CommandGroup(replacing: .newItem) {
      item(.newChat, state)
      item(.search, state)
    }
    CommandGroup(replacing: .sidebar) {
      item(.toggleSidebar, state)
      item(.toggleDetails, state)
      item(.togglePanel, state)
      Divider()
      item(.changeTheme, state)
      Divider()
      item(.refresh, state)
      Divider()
    }
    CommandMenu("Chat") {
      item(.focusMessage, state)
      item(.chooseModel, state)
      item(.chooseProject, state)
      Divider()
      item(.stop, state)
      item(.jumpToLatest, state)
      Divider()
      item(.copyMarkdown, state)
      item(.archive, state)
    }
    CommandMenu("Go") {
      item(.nextChat, state)
      item(.previousChat, state)
      Divider()
      // The first nine chats by name, so the menu doubles as a list of where ⌘1–⌘9 go.
      ForEach(Array(state.chats.enumerated()), id: \.element.id) { index, entry in
        Button(entry.title) { model.open(entry.id) }
          .keyboardShortcut(KeyEquivalent(Character(String(index + 1))))
      }
    }
    CommandGroup(replacing: .help) {
      item(.shortcuts, state)
    }
  }

  private func item(_ command: AppCommand, _ state: MenuState) -> some View {
    Button(command.title(state)) { command.perform(model) }
      .keyboardShortcut(command.key, modifiers: command.modifiers)
      .disabled(!command.isEnabled(state))
  }
}
