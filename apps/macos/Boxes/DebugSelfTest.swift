#if DEBUG
  import AppKit

  /// `Boxes -selftest YES` presses every menu shortcut and clicks the controls that sit under
  /// the title bar, prints one line per check, and quits. It needs a server with a few chats.
  @MainActor
  enum DebugSelfTest {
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
      guard UserDefaults.standard.bool(forKey: "selftest") else { return }
      Task {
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
        // -selftestOnly composer leaves out everything but the message box.
        if UserDefaults.standard.string(forKey: "selftestOnly") != "composer" {
          await shortcuts(model)
          await keyboard(model)
          await clicks(model, window)
          await panel(model, window)
        }
        await composer(model)

        print(failures == 0 ? "selftest: all passed" : "selftest: \(failures) FAILED")
        NSApp.terminate(nil)
      }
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
      await pause(0.6)
      // Settings opens on the tab it was last left on, and is named after it.
      let settings = NSApp.windows.filter {
        $0.isVisible && ["General", "Appearance", "Shortcuts"].contains($0.title)
      }
      check("⌘, opens Settings", !settings.isEmpty)
      settings.forEach { $0.close() }
      DebugInput.window?.makeKeyAndOrderFront(nil)
      await pause(0.3)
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

      // The account menu, by keyboard: down to Theme, right into it, Esc out and out again.
      await click(CGPoint(x: 100, y: window.frame.height - 28), window)
      check("click on the account opens its menu", model.floating.isShowing("account"))
      let menu = model.floating.surface?.menu
      for _ in 0..<3 { await DebugInput.press(DebugInput.down, DebugInput.arrow, settle: 0.1) }
      await press(DebugInput.right, DebugInput.arrow)
      check("→ opens the Theme submenu", menu?.sub != nil && menu?.highlight[1] == 0)
      await press(DebugInput.escape)
      check("Esc closes the submenu first", menu?.sub == nil && model.floating.isShowing("account"))
      await press(DebugInput.escape)
      check("Esc closes the menu", !model.floating.isOpen)
      await pause(0.3)
      check("after a menu, the message box has the keyboard", composerFocused)

      // A right click on a chat in the sidebar opens the custom menu at the pointer.
      if let row = sidebarRow(window) {
        await click(row, window, right: true)
        check(
          "right click on a chat opens its menu",
          model.floating.surface?.id.hasPrefix("chat:") == true)
        await click(CGPoint(x: window.frame.width / 2, y: window.frame.height / 2), window)
        check("click outside closes the menu", !model.floating.isOpen)
      }
    }

    /// Somewhere on the current chat's row: under the pointer-sized marker the sidebar draws
    /// for it, found by looking for the row's right-click catcher.
    private static func sidebarRow(_ window: NSWindow) -> CGPoint? {
      guard let content = window.contentView else { return nil }
      var found: NSView?
      func walk(_ view: NSView) {
        if found == nil, String(describing: type(of: view)).contains("CatcherView"),
          view.convert(view.bounds, to: nil).maxX <= Layout.sidebarWidth + 1
        {
          found = view
        }
        for child in view.subviews where found == nil { walk(child) }
      }
      walk(content)
      guard let found else { return nil }
      let frame = found.convert(found.bounds, to: nil)
      return CGPoint(x: frame.midX, y: window.frame.height - frame.midY)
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
