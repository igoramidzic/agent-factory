#if DEBUG
  import AppKit
  import SwiftUI

  /// Debug builds can photograph their own window and quit, so the interface can be checked
  /// from a script without screen-recording permission:
  ///
  ///     Boxes -snapshot new-chat -theme dark
  ///     Boxes -snapshot chat -snapshotChat <chat id> -snapshotOverlay palette
  ///
  /// The picture is written to the app's temporary folder and its path printed. Give each run a
  /// `-snapshotName` to take several at once.
  @MainActor
  enum DebugSnapshot {
    static func runIfAsked(_ model: AppModel) {
      let defaults = UserDefaults.standard
      guard let name = defaults.string(forKey: "snapshot") else { return }
      Task {
        for _ in 0..<80 where model.phase == .loading || (model.phase == .ready && !model.tasksLoaded) {
          try? await Task.sleep(nanoseconds: 100_000_000)
        }
        var window = NSApp.windows.first { $0.contentView != nil && $0.isVisible }
        let main = window
        if let size = defaults.string(forKey: "snapshotSize")?.split(separator: "x"),
          size.count == 2, let width = Double(size[0]), let height = Double(size[1])
        {
          window?.setContentSize(NSSize(width: width, height: height))
        }
        if let theme = defaults.string(forKey: "theme").flatMap(ThemeID.init) { model.theme = theme }
        if let chat = defaults.string(forKey: "snapshotChat") { model.open(chat) }
        // Pages other than a chat go by their names: "reviews:12-34" is one merge request.
        switch name {
        case "projects": model.route = .projects
        case "jira": model.route = .jira
        case "reviews": model.route = .reviews(nil)
        case "settings": model.route = .settings(.general)
        case "memory": model.route = .settings(.memory)
        case "skills": model.route = .settings(.skills)
        case "plugins": model.route = .settings(.plugins)
        case let name where name.hasPrefix("reviews:"):
          let ids = name.dropFirst(8).split { "/-".contains($0) }.compactMap { Int($0) }
          if ids.count == 2 { model.route = .reviews(ReviewKey(project: ids[0], iid: ids[1])) }
        case let name where name.hasPrefix("shared:"):
          model.route = .shared(String(name.dropFirst(7)))
        default: break
        }
        // -snapshotPanel requests|side-chat|sub-agents|changes opens the panel on that tool, and
        // "document:<id>" or "skill:<name>" on one of those.
        if let panel = defaults.string(forKey: "snapshotPanel") {
          for _ in 0..<80 where model.currentChat?.loaded != true {
            try? await Task.sleep(nanoseconds: 100_000_000)
          }
          let parts = panel.split(separator: ":", maxSplits: 1).map(String.init)
          switch parts[0] {
          case "document" where parts.count == 2: model.openDocument(parts[1])
          case "skill" where parts.count == 2: model.openSkill(parts[1])
          case "new": model.setPanel(.open)
          default: if let tool = PanelTool(rawValue: parts[0]) { model.openPanel(tool) }
          }
        }
        // -snapshotProject <name> picks that project for the new chat and for the project overlays.
        let project = defaults.string(forKey: "snapshotProject")
        let named = model.projects?.first { project == nil || $0.name == project }
        if project != nil { model.choose(named) }
        switch defaults.string(forKey: "snapshotOverlay") {
        case "palette": model.palette = .commands
        case "themes": model.palette = .themes
        case "shortcuts": model.shortcutsOpen = true
        case "details":
          model.detailsOpen = true
          try? await Task.sleep(nanoseconds: 600_000_000)
          if !model.wideWindow { model.detailsPopoverOpen = true }
        case "no-details": model.detailsOpen = false
        case "panel", "panel-full", "changes", "changes-empty":
          try? await Task.sleep(nanoseconds: 600_000_000)
          let overlay = defaults.string(forKey: "snapshotOverlay") ?? ""
          if overlay.hasPrefix("changes"), let chat = model.currentChat {
            if overlay == "changes" { chat.changes.debugShow(.sample) }
            chat.panel.show(PanelTab(.changes))
          }
          model.setPanel(overlay == "panel-full" ? .full : .open)
        case "collapsed": model.sidebarCollapsed = true
        case "sort":
          // The sort button only shows under the pointer, so its menu is opened by hand.
          model.floating.menu(
            "sort:debug", anchor: CGRect(x: 232, y: 142, width: 20, height: 20),
            placement: .below(.trailing), width: 176,
            entries: [
              .label("Sort chats by"),
              .item("Last updated", checked: model.sort == "updated") {},
              .item("Created", checked: model.sort == "created") {},
            ])
        case "settings": model.openSettings()
        case "projects": model.projectPickerOpen = true
        case "project": model.projectEditor = ProjectEditor(project: nil)
        case "project-edit": model.projectEditor = ProjectEditor(project: named)
        case "project-delete": model.projectEditor = ProjectEditor(project: named, deletes: true)
        case "project-manage":
          let picked = named.map { model.choices(of: $0) } ?? []
          model.projectEditor = ProjectEditor(picking: .init(initial: picked) { _ in })
        case "setup", "setup-saving":
          // Any chat, shown as one that sets up a project.
          for _ in 0..<80 where model.currentChat?.loaded != true {
            try? await Task.sleep(nanoseconds: 100_000_000)
          }
          if let chat = model.currentChat {
            chat.setup.sample =
              "Setup notes: Install with pnpm, then run the tests.\n\nRecommended profile: Node.js"
            chat.task?.setupEnvironment = true
            if defaults.string(forKey: "snapshotOverlay") == "setup-saving" {
              chat.setup.debugSaving()
            }
          }
        case "share": model.sharing = model.currentChat?.id
        case "changelog": model.showChangelog()
        case "changelog-entry", "changelog-full":
          model.showChangelog()
          model.changelog.select(ChangelogEntry.all.first?.id)
          model.changelog.expanded = defaults.string(forKey: "snapshotOverlay") == "changelog-full"
        case "undo":
          for _ in 0..<2 { model.toasts.undoable(did: "Archived", one: "chat", many: "chats") {} }
          model.toast("That did not work.", isError: true)
        case "changelog-count": model.changelog.debugUnseen(3)
        case "feedback":
          model.sharingFeedback = model.currentChat.map { .init(chat: $0.id, seq: 0, rating: .good) }
        case "check-in":
          try? await Task.sleep(nanoseconds: 800_000_000)
          model.currentChat?.feedback.debugAsk()
        case "models": model.modelPickerOpen = true
        case "archive":
          try? await Task.sleep(nanoseconds: 800_000_000)
          if let task = model.currentChat?.task { await model.archive(task) }
        case let name?: await DebugPanels.show(name, model)
        default: break
        }
        if let text = defaults.string(forKey: "snapshotDraft") {
          // With -snapshotSend YES the text is really sent, on the cheapest model.
          let send = defaults.bool(forKey: "snapshotSend")
          let cheap = ModelSelection(model: defaults.string(forKey: "snapshotModel"), effort: "low")
          if case .chat = model.route, let chat = model.currentChat {
            for _ in 0..<50 where !chat.loaded { try? await Task.sleep(nanoseconds: 100_000_000) }
            chat.draft = text
            if send {
              chat.selection = cheap
              await chat.send()
              print("sent: error=\(chat.sendError ?? "none")")
            }
          } else {
            model.draft.text = text
            if send {
              model.draft.selection = cheap
              await model.createChat()
              if case .chat(let id) = model.route { print("created: \(id)") }
              print("create: error=\(model.createError ?? "none")")
            }
          }
        }
        if defaults.bool(forKey: "snapshotCollapsed") { model.sidebarCollapsed = true }
        await DebugSelfTest.stage(model)
        let delay = defaults.double(forKey: "snapshotDelay")
        try? await Task.sleep(nanoseconds: UInt64((delay > 0 ? delay : 2.5) * 1_000_000_000))
        // -snapshotScroll 0 shows the page from that far down.
        if let top = defaults.string(forKey: "snapshotScroll").flatMap(Double.init),
          let scroll = window?.contentView.flatMap(largestScroll)
        {
          scroll.contentView.scroll(to: CGPoint(x: 0, y: top))
          scroll.reflectScrolledClipView(scroll.contentView)
          try? await Task.sleep(nanoseconds: 400_000_000)
        }
        // -snapshotClicks "40,770;r:120,300" clicks those points, from the window's top left
        // corner; "r:" makes it a right click. -snapshotKeys "down,down,right" then presses
        // those keys. Together they open a menu and move through it.
        // -snapshotSettle 0.03 takes the picture that soon after the last click, to catch a
        // menu as it opens.
        let quick = defaults.double(forKey: "snapshotSettle")
        for click in (defaults.string(forKey: "snapshotClicks") ?? "").split(separator: ";") {
          let right = click.hasPrefix("r:")
          let numbers = click.dropFirst(right ? 2 : 0).split(separator: ",").compactMap {
            Double($0)
          }
          if numbers.count == 2 {
            await DebugInput.click(
              CGPoint(x: numbers[0], y: numbers[1]), right: right, settle: quick > 0 ? quick : 0.5)
          }
        }
        // -snapshotDrag "100,200>400,300" drags from one point to another, and with
        // -snapshotHold YES keeps the button down for the picture. -snapshotType "text" types
        // into whatever has the keyboard.
        let ends = (defaults.string(forKey: "snapshotDrag") ?? "").split(separator: ">").map {
          $0.split(separator: ",").compactMap { Double($0) }
        }
        if ends.count == 2, ends.allSatisfy({ $0.count == 2 }) {
          await DebugInput.drag(
            from: CGPoint(x: ends[0][0], y: ends[0][1]), to: CGPoint(x: ends[1][0], y: ends[1][1]),
            hold: defaults.bool(forKey: "snapshotHold"))
        }
        if let text = defaults.string(forKey: "snapshotType") { await DebugInput.type(text) }
        for key in (defaults.string(forKey: "snapshotKeys") ?? "").split(separator: ",") {
          // "cmd+return" holds the command key down.
          let command = key.hasPrefix("cmd+")
          let name = String(key.dropFirst(command ? 4 : 0))
          let arrow = ["up", "down", "left", "right"].contains(name)
          await DebugInput.press(
            DebugInput.named[name] ?? name,
            (arrow ? DebugInput.arrow : []).union(command ? .command : []), settle: 0.25)
        }
        if quick == 0,
          defaults.string(forKey: "snapshotClicks") != nil
            || defaults.string(forKey: "snapshotKeys") != nil
        {
          try? await Task.sleep(nanoseconds: 400_000_000)
        }
        // -snapshotHold 5 waits that much longer, for what the clicks and keys started.
        let hold = defaults.double(forKey: "snapshotHold")
        if hold > 0 { try? await Task.sleep(nanoseconds: UInt64(hold * 1_000_000_000)) }
        // -snapshotHitch panel|sidebar toggles it twelve times and prints, for each, the gaps
        // over 20 ms between turns of the main run loop: the frames a slide dropped.
        if let what = defaults.string(forKey: "snapshotHitch") {
          var total = 0
          var worst = 0
          LayerCount.start()
          for round in 0..<12 {
            var gaps: [Int] = []
            var at: [Int] = []
            var last = CACurrentMediaTime()
            let from = last
            let timer = Timer(timeInterval: 0.004, repeats: true) { _ in
              let now = CACurrentMediaTime()
              if now - last > 0.02 {
                gaps.append(Int((now - last) * 1000))
                at.append(Int((last - from) * 1000))
              }
              last = now
            }
            RunLoop.main.add(timer, forMode: .common)
            if what == "sidebar" {
              withAnimation(.panel) { model.sidebarCollapsed.toggle() }
            } else {
              model.togglePanel()
            }
            let began = CACurrentMediaTime()
            LayerCount.times = [:]
            LayerCount.places = [:]
            try? await Task.sleep(nanoseconds: 700_000_000)
            timer.invalidate()
            if round == 2 || round == 3 {
              for (key, value) in LayerCount.times.sorted(by: { $0.value.count > $1.value.count }) {
                print(
                  "hitch round \(round) drew \(key) at "
                    + value.map { String(Int(($0 - began) * 1000)) }.joined(separator: " ")
                    + " places " + (LayerCount.places[key] ?? []).joined(separator: " "))
              }
            }
            total += gaps.reduce(0, +)
            worst = max(worst, gaps.max() ?? 0)
            print("hitch \(what) \(round): \(gaps) starting at \(at) ms")
          }
          print("hitch total \(total) ms, worst \(worst) ms")
          let during = LayerCount.counts
          LayerCount.counts = [:]
          try? await Task.sleep(nanoseconds: 2_000_000_000)
          print("hitch idle afterwards, 2 s: \(LayerCount.counts)")
          LayerCount.counts = during
          for (key, count) in LayerCount.counts.sorted(by: { $0.value > $1.value }).prefix(14) {
            print("hitch drew \(count)x \(key)")
          }
        }
        // -snapshotPanelAfter 0.15 opens or closes the side panel and photographs it that many
        // seconds into the slide.
        let after = defaults.double(forKey: "snapshotPanelAfter")
        if after > 0 {
          model.togglePanel()
          try? await Task.sleep(nanoseconds: UInt64(after * 1_000_000_000))
        }
        print("floating: \(model.floating.surface?.id ?? "none")")
        // Settings opens in a window of its own, which is the one to photograph.
        if defaults.string(forKey: "snapshotOverlay") == "settings" {
          window = NSApp.windows.first { $0 !== main && $0.isVisible && $0.frame.height > 60 } ?? main
        }
        if let chat = model.currentChat {
          print(
            "chat: status=\(chat.task?.status ?? "?") live=\(chat.isLive) entries=\(chat.thread.entries.count) echo=\(chat.echo != nil)"
          )
        }
        if let window, let image = isLocked ? draw(window) : capture(window) {
          let url = FileManager.default.temporaryDirectory.appendingPathComponent(
            (defaults.string(forKey: "snapshotName") ?? name) + ".png")
          try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?
            .write(to: url)
          print("snapshot: \(url.path)")
        }
        NSApp.terminate(nil)
      }
    }

    private static func largestScroll(in view: NSView) -> NSScrollView? {
      func area(_ view: NSView) -> CGFloat { view.bounds.width * view.bounds.height }
      let inside = view.subviews.compactMap(largestScroll).max { area($0) < area($1) }
      guard let own = view as? NSScrollView else { return inside }
      return inside.map { area($0) > area(own) ? $0 : own } ?? own
    }

    /// Nothing is on screen to photograph while the Mac is locked.
    private static var isLocked: Bool {
      let session = CGSessionCopyCurrentDictionary() as? [String: Any]
      return session?["CGSSessionScreenIsLocked"] as? Bool == true
    }

    /// The window as it draws itself. Close to what is on screen, but without what the window
    /// server adds, such as blur.
    private static func draw(_ window: NSWindow) -> CGImage? {
      guard let view = window.contentView?.superview ?? window.contentView,
        let picture = view.bitmapImageRepForCachingDisplay(in: view.bounds)
      else { return nil }
      view.cacheDisplay(in: view.bounds, to: picture)
      return picture.cgImage
    }

    /// An app may photograph its own windows without asking. The call is looked up by name
    /// because the SDK no longer declares it.
    private static func capture(_ window: NSWindow) -> CGImage? {
      typealias Capture = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
      guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage")
      else { return nil }
      let capture = unsafeBitCast(symbol, to: Capture.self)
      // This window only, at full resolution, without its shadow.
      return capture(.null, 1 << 3, UInt32(window.windowNumber), 1 | 1 << 3)?.takeRetainedValue()
    }
  }

  extension ChangesResponse {
    /// Made-up changes, enough to show every kind of line and file.
    static let sample = ChangesResponse(
      baseBranch: "main", baseSha: "51d2dac04aa898250ef825ee15a5bd9024a995ae",
      branch: "boxes/greeting",
      files: [
        ChangedFile(
          path: "src/lib/greeting.ts", status: "modified", additions: 6, deletions: 2,
          diff: """
            @@ -1,9 +1,13 @@ export const DEFAULT_NAME = "world";
             import { capitalize } from "./text";
             
            -export function greeting(name: string): string {
            -  return "Hello, " + name;
            +/** A greeting for `name`, or for everyone when there is none. */
            +export function greeting(name?: string, options: { excited?: boolean; language?: "en" | "fr" } = {}): string {
            +  const who = name ? capitalize(name.trim()) : DEFAULT_NAME;
            +  const hello = options.language === "fr" ? "Bonjour" : "Hello";
            +  const mark = options.excited ? "!" : ".";
            +  return `${hello}, ${who}${mark}`;
             }
             
             export function farewell(name: string): string {
               return "Goodbye, " + name;
             }
            @@ -24,3 +28,3 @@ export function farewell(name: string): string {
             
            -export default greeting
            +export default greeting;
            \\ No newline at end of file
            """),
        ChangedFile(
          path: "src/lib/text.ts", status: "added", additions: 4, deletions: 0,
          diff: """
            @@ -0,0 +1,4 @@
            +/** The first letter in upper case. */
            +export function capitalize(text: string): string {
            +  return text.slice(0, 1).toUpperCase() + text.slice(1);
            +}
            """),
        ChangedFile(
          path: "test/greeting.test.ts", status: "modified", additions: 3, deletions: 1,
          diff: """
            @@ -4,5 +4,7 @@ describe("greeting", () => {
               it("greets by name", () => {
            -    expect(greeting("ada")).toBe("Hello, ada");
            +    expect(greeting("ada")).toBe("Hello, Ada.");
            +    expect(greeting()).toBe("Hello, world.");
            +    expect(greeting("ada", { excited: true })).toBe("Hello, Ada!");
               });
             });
            """),
        ChangedFile(
          path: "docs/old-notes.md", status: "deleted", additions: 0, deletions: 2,
          diff: """
            @@ -1,2 +0,0 @@
            -# Notes
            -Greetings are plain strings for now.
            """),
        ChangedFile(
          path: "assets/logo.png", status: "modified", binary: true, additions: 0, deletions: 0,
          diff: nil),
      ])
  }

  /// Counts which layers are drawn again, by what they belong to and their size.
  enum LayerCount {
    nonisolated(unsafe) static var counts: [String: Int] = [:]
    nonisolated(unsafe) static var times: [String: [Double]] = [:]
    nonisolated(unsafe) static var places: [String: [String]] = [:]

    static func start() {
      guard let a = class_getInstanceMethod(CALayer.self, #selector(CALayer.display)),
        let b = class_getInstanceMethod(CALayer.self, #selector(CALayer.debugCountedDisplay))
      else { return }
      method_exchangeImplementations(a, b)
    }
  }

  extension CALayer {
    @objc fileprivate func debugCountedDisplay() {
      var owner = delegate.map { String(describing: type(of: $0)) } ?? "none"
      if let view = delegate as? NSView, let parent = view.superview {
        owner += " in " + String(describing: type(of: parent))
      }
      let key =
        "\(String(describing: type(of: self))) of \(owner) \(Int(bounds.width))x\(Int(bounds.height))"
      LayerCount.counts[key, default: 0] += 1
      LayerCount.times[key, default: []].append(CACurrentMediaTime())
      let origin = convert(CGPoint.zero, to: nil)
      LayerCount.places[key, default: []].append(
        String(format: "%.2f,%.2f", origin.x, origin.y))
      debugCountedDisplay()
    }
  }
#endif
