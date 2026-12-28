#if DEBUG
  import AppKit

  /// `Boxes -selftest YES` presses every menu shortcut, clicks the controls that sit under the
  /// title bar and opens every page, prints one line per check, and quits. It needs a server with
  /// a few chats. `-selftest keyboard,panel` runs those parts only, so that several copies of the
  /// app can share the work. `-selftest logic` needs no server.
  @MainActor
  enum DebugSelfTest {
    private static let parts = [
      "logic", "shortcuts", "keyboard", "clicks", "panel", "pages", "plans", "composer",
    ]
    private static var failures = 0
    private static var lines: [String] = []

    /// Printed, and kept in a file for when the app was started without a terminal.
    static func log(_ line: String) {
      print(line)
      fflush(stdout)
      lines.append(line)
      let url = FileManager.default.temporaryDirectory.appendingPathComponent("selftest.log")
      try? lines.joined(separator: "\n").write(to: url, atomically: true, encoding: .utf8)
    }

    static func runIfAsked(_ model: AppModel) {
      guard let asked = UserDefaults.standard.string(forKey: "selftest") else { return }
      let named = asked.split(separator: ",").map(String.init).filter(parts.contains)
      let run = named.isEmpty ? parts : named
      Task {
        if run.contains("logic") { logic() }
        if run == ["logic"] { return finish() }
        for _ in 0..<80 where model.phase == .loading || (model.phase == .ready && !model.tasksLoaded) {
          await pause(0.1)
        }
        guard model.phase == .ready, let window = NSApp.windows.first(where: { $0.isVisible })
        else {
          log("selftest: FAIL not connected")
          NSApp.terminate(nil)
          return
        }
        window.setContentSize(NSSize(width: 1280, height: 800))
        await pause(0.5)

        log("selftest: active \(NSApp.isActive), key \(window.isKeyWindow)")
        if run.contains("shortcuts") { await shortcuts(model) }
        if run.contains("keyboard") { await keyboard(model) }
        if run.contains("clicks") { await clicks(model, window) }
        if run.contains("panel") { await panel(model, window) }
        if run.contains("pages") { await pages(model) }
        if run.contains("plans") { await plans(model) }
        if run.contains("composer") { await composer(model) }

        finish()
      }
    }

    private static func finish() {
      print(failures == 0 ? "selftest: all passed" : "selftest: \(failures) FAILED")
      NSApp.terminate(nil)
    }

    // MARK: Shortcuts

    private static func shortcuts(_ model: AppModel) async {
      let chats = model.orderedChats
      model.newChat()
      model.sidebarCollapsed = false
      model.detailsOpen = false
      await pause(0.3)

      await press("k", [.command])
      check("⌘K opens search", model.palette == .commands)
      await press("k", [.command])
      check("⌘K closes search", model.palette == nil)

      // Held down, a shortcut acts once: two repeats must not close search and open it again.
      await press("k", [.command], held: 2)
      check("⌘K held down acts once", model.palette == .commands)
      await press("k", [.command])

      await press("t", [.command, .shift])
      check("⇧⌘T opens themes", model.palette == .themes)
      model.palette = nil

      await press("/", [.command])
      check("⌘/ opens shortcuts", model.shortcutsOpen)
      await press("/", [.command])
      check("⌘/ closes shortcuts", !model.shortcutsOpen)

      await press("s", [.command, .control])
      check("⌃⌘S hides sidebar", model.sidebarCollapsed)
      await press("s", [.command, .control])
      check("⌃⌘S shows sidebar", !model.sidebarCollapsed)

      await press("o", [.command, .shift])
      check("⇧⌘O opens projects", model.projectPickerOpen)
      model.projectPickerOpen = false
      await pause(0.3)

      await press("m", [.command, .shift])
      check("⇧⌘M opens models", model.modelPickerOpen)
      model.modelPickerOpen = false
      await pause(0.3)

      let focus = model.focusComposer
      await press("l", [.command])
      check("⌘L focuses message box", model.focusComposer == focus + 1)
      check("message box has the keyboard", composerFocused)

      guard chats.count >= 2 else {
        log("selftest: skipped chat shortcuts (needs two chats)")
        return
      }
      await press("1", [.command])
      check("⌘1 opens first chat", model.route == .chat(chats[0].id))
      await press("2", [.command])
      check("⌘2 opens second chat", model.route == .chat(chats[1].id))
      await press(DebugInput.up, [.command, .option, .function, .numericPad])
      check("⌥⌘↑ previous chat", model.route == .chat(chats[0].id))
      await press(DebugInput.down, [.command, .option, .function, .numericPad])
      check("⌥⌘↓ next chat", model.route == .chat(chats[1].id))
      await press("\t", [.control])
      check("⌃⇥ next chat", model.route == .chat(chats[(2) % chats.count].id))

      await press("i", [.command])
      check("⌘I shows details", model.detailsOpen)
      await press("i", [.command])
      check("⌘I hides details", !model.detailsOpen)

      // It opens by itself where a plan waits.
      model.setPanel(.closed)
      await pause(0.3)
      await press("b", [.command, .option])
      check("⌥⌘B shows the side panel", model.currentChat?.panel.state == .open)
      await press("b", [.command, .option])
      check("⌥⌘B hides the side panel", model.currentChat?.panel.state == .closed)

      let jump = model.jumpToLatest
      await press("j", [.command])
      check("⌘J jumps to latest", model.jumpToLatest == jump + 1)

      // The clipboard is put back afterwards: this test must not cost anyone what they copied.
      let board = NSPasteboard.general
      let saved = (board.pasteboardItems ?? []).map { item -> NSPasteboardItem in
        let copy = NSPasteboardItem()
        for type in item.types {
          if let data = item.data(forType: type) { copy.setData(data, forType: type) }
        }
        return copy
      }
      let count = board.changeCount
      await press("c", [.command, .shift])
      check(
        "⇧⌘C copies Markdown",
        board.changeCount != count && (board.string(forType: .string) ?? "").count > 20)
      board.clearContents()
      if !saved.isEmpty { board.writeObjects(saved) }

      await press("n", [.command])
      check("⌘N new chat", model.route == .newChat)

      await press(",", [.command])
      check("⌘, opens Settings", model.route == .settings(.general))
      model.newChat()
      await pause(0.3)

      // ⌘Z takes back all that one notice counts, unless something was typed since.
      var undone = 0
      model.draft.text = ""
      for _ in 0..<2 {
        model.toasts.undoable(did: "Archived", one: "chat", many: "chats") { undone += 1 }
      }
      check("doing the same again counts up", model.toasts.shown.last?.message == "Archived 2 chats")
      await press("z")
      await press("z", [.command])
      check("⌘Z takes back typing first", undone == 0)
      model.draft.text = ""
      model.toasts.undoable(did: "Archived", one: "chat", many: "chats") { undone += 1 }
      await press("z", [.command])
      check("⌘Z undoes the latest", undone == 3)
      check("undoing says so", model.toasts.shown.last?.message == "Restored 3 chats")
    }

    // MARK: Pages

    private static func pages(_ model: AppModel) async {
      let pages: [(String, AppModel.Route)] = [
        ("projects", .projects), ("settings", .settings(.general)), ("memory", .settings(.memory)),
        ("skills", .settings(.skills)), ("plugins", .settings(.plugins)),
      ]
      for (name, page) in pages {
        model.route = page
        await pause(0.4)
        check("\(name) opens, and takes the keyboard from the message box", !composerFocused)
      }
      model.newChat()
      await pause(0.3)
      check("the message box has the keyboard on a new chat", composerFocused)

      check(
        "every changelog entry can be read",
        !ChangelogEntry.files.isEmpty && ChangelogEntry.all.count == ChangelogEntry.files.count)
      model.changelog.debugUnseen(3)
      model.showChangelog()
      await pause(0.3)
      check("opening What’s new counts its entries as seen", model.changelog.unseen.isEmpty)
      check("What’s new takes the keyboard from the message box", !composerFocused)
      model.changelog.expanded = true
      await press(DebugInput.escape)
      check("Esc shrinks What’s new first", model.changelogOpen && !model.changelog.expanded)
      await press(DebugInput.escape)
      await pause(0.3)
      check("Esc then closes it", !model.changelogOpen && composerFocused)
    }

    // MARK: Keyboard

    /// Where typing goes while something is open over the page, and where it goes afterwards.
    private static func keyboard(_ model: AppModel) async {
      model.newChat()
      model.draft.text = ""
      await pause(0.5)

      await press("k", [.command])
      await pause(0.3)
      await press("z")
      await press("q")
      check("after ⌘K, typing goes to search", model.paletteQuery == "zq")
      check("after ⌘K, nothing reaches the draft", model.draft.text.isEmpty && !composerFocused)
      await press(DebugInput.escape)
      await pause(0.3)
      check("Esc closes search", model.palette == nil)
      check("after Esc, the message box has the keyboard", composerFocused)

      await press("t", [.command, .shift])
      await pause(0.3)
      await press("x")
      check("after ⇧⌘T, typing goes to the theme search", model.paletteQuery == "x")
      await press(DebugInput.escape)
      await press(DebugInput.escape)
      await pause(0.3)
      check("Esc twice closes themes", model.palette == nil && composerFocused)

      if model.hasProjectPicker {
        await press("o", [.command, .shift])
        await pause(0.4)
        await press("q")
        check(
          "projects take the keyboard",
          model.floating.isShowing("projects") && model.draft.text.isEmpty && !composerFocused)
        await press(DebugInput.escape)
        await pause(0.3)
        check("Esc closes projects", !model.projectPickerOpen && !model.floating.isOpen)
        check("the message box has the keyboard again", composerFocused)
      }

      if model.hasModelPicker, let before = model.draftModel?.choice {
        await press("m", [.command, .shift])
        await pause(0.4)
        check("⇧⌘M opens the model popover", model.floating.isShowing("models"))
        await press(DebugInput.left, DebugInput.arrow)
        let moved = model.draftModel?.choice
        await press(DebugInput.right, DebugInput.arrow)
        check(
          "arrow keys move the model slider",
          moved != before && model.draftModel?.choice == before && model.draft.text.isEmpty)
        await press(DebugInput.escape)
        await pause(0.3)
        check("Esc closes the model popover", !model.modelPickerOpen && composerFocused)
        model.draft.selection = ModelSelection()
      }
    }

    // MARK: Side panel and menus

    private static func panel(_ model: AppModel, _ window: NSWindow) async {
      guard let first = model.orderedChats.first else {
        log("selftest: skipped panel and menu checks (needs a chat)")
        return
      }
      model.sidebarCollapsed = false
      model.open(first.id)
      await pause(0.8)
      guard let chat = model.currentChat else { return }
      chat.panel.state = .closed
      _ = chat.panel.close(PanelTool.changes.rawValue)
      await pause(0.3)

      // The panel button sits in the corner, where the panel's own hide button then is.
      let corner = CGPoint(x: window.frame.width - 22, y: 26)
      await click(corner, window)
      check("click on the panel button opens the panel", chat.panel.state == .open)
      await click(corner, window)
      check("click on the panel's hide button closes it", chat.panel.state == .closed)

      model.setPanel(.full)
      await pause(0.5)
      check("a panel that fills the page takes the keyboard from the message box", !composerFocused)
      await press(DebugInput.escape)
      check("Esc restores a maximized panel", chat.panel.state == .open)
      await pause(0.4)
      check("beside the panel, the message box has the keyboard", composerFocused)
      await press(DebugInput.escape)
      check("Esc leaves the panel while a message is being written", chat.panel.state == .open)
      model.setPanel(.closed)
      await pause(0.4)

      // The account menu, by keyboard: down to its submenu, right into it, Esc out and out again.
      await click(CGPoint(x: 100, y: window.frame.height - 28), window)
      check("click on the account opens its menu", model.floating.isShowing("account"))
      let menu = model.floating.surface?.menu
      let theme = menu?.entries.firstIndex { $0.children != nil }
      for _ in 0..<8 where menu?.highlight[0] != theme {
        await DebugInput.press(DebugInput.down, DebugInput.arrow, settle: 0.1)
      }
      await press(DebugInput.right, DebugInput.arrow)
      check("→ opens the Theme submenu", menu?.sub != nil && menu?.highlight[1] == 0)
      await press(DebugInput.escape)
      check("Esc closes the submenu first", menu?.sub == nil && model.floating.isShowing("account"))
      await press(DebugInput.escape)
      check("Esc closes the menu", !model.floating.isOpen)
      await pause(0.3)
      check("after a menu, the message box has the keyboard", composerFocused)

      // A right click in the sidebar opens the custom menu of what is under the pointer.
      var menus: Set<String> = []
      for row in sidebarRows(window) {
        await click(row, window, right: true)
        if let id = model.floating.surface?.id { menus.insert(String(id.prefix { $0 != ":" })) }
        await click(CGPoint(x: window.frame.width / 2, y: window.frame.height / 2), window)
        check("click outside closes the menu", !model.floating.isOpen)
        if menus.contains("chat") { break }
      }
      check("right click on a chat opens its menu", menus.contains("chat"))
    }

    /// The rows of the sidebar, found by looking for their right-click catchers.
    private static func sidebarRows(_ window: NSWindow) -> [CGPoint] {
      var rows: [CGPoint] = []
      func walk(_ view: NSView) {
        let frame = view.convert(view.bounds, to: nil)
        if String(describing: type(of: view)).contains("CatcherView"),
          frame.maxX <= Layout.sidebarWidth + 1
        {
          rows.append(CGPoint(x: frame.midX, y: window.frame.height - frame.midY))
        }
        view.subviews.forEach(walk)
      }
      if let content = window.contentView { walk(content) }
      return rows
    }

    // MARK: Clicks

    private static func clicks(_ model: AppModel, _ window: NSWindow) async {
      model.newChat()
      model.palette = nil
      model.sidebarCollapsed = false
      await pause(0.4)

      // Below the title bar: proves that a posted click works at all.
      await click(CGPoint(x: 100, y: 66), window)
      check("click on Search opens it", model.palette == .commands)
      model.palette = nil
      await pause(0.3)

      // In the strip the title bar used to own.
      await click(CGPoint(x: Layout.sidebarWidth - 22, y: 26), window)
      check("click on hide-sidebar (under the title bar)", model.sidebarCollapsed)
      // Closed, the button sits right after the logo.
      await click(CGPoint(x: Layout.brandWidth(model.titleInset) - 14, y: 26), window)
      check("click on show-sidebar, beside the logo (under the title bar)", !model.sidebarCollapsed)

      if let chat = model.orderedChats.first {
        model.open(chat.id)
        model.detailsOpen = false
        await pause(0.6)
        await click(CGPoint(x: window.frame.width - 54, y: 26), window)
        check("click on details toggle (under the title bar)", model.detailsOpen)
        model.detailsOpen = false
      }

      // Empty header: the system should still treat it as the title bar and move the window.
      let empty = NSPoint(x: window.frame.width / 2, y: window.frame.height - 26)
      let hit = window.contentView?.superview?.hitTest(empty)
      log("selftest: empty header is hit by \(hit.map { String(describing: type(of: $0)) } ?? "nothing")")
      model.newChat()
    }

    // MARK: Helpers

    static func check(_ name: String, _ passed: Bool) {
      if !passed { failures += 1 }
      log("selftest: \(passed ? "ok  " : "FAIL") \(name)")
    }

    static func pause(_ seconds: Double) async { await DebugInput.pause(seconds) }

    static func press(
      _ key: String, _ modifiers: NSEvent.ModifierFlags = [], held repeats: Int = 0
    ) async {
      await DebugInput.press(key, modifiers, held: repeats)
    }

    static func click(_ point: CGPoint, _ window: NSWindow, right: Bool = false) async {
      await DebugInput.click(point, right: right)
    }

    static var composerFocused: Bool {
      DebugInput.window?.firstResponder is MessageTextView
    }
  }
#endif
