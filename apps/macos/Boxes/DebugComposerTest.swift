#if DEBUG
  import AppKit
  import SwiftUI

  /// The message box's part of the self-test. Without more it only types: nothing is sent,
  /// uploaded or dictated. With `-selftestSend YES` it does all three, which is for a made-up
  /// server and never for a real one:
  ///
  ///     Boxes -selftest composer
  extension DebugSelfTest {
    private static var box: MessageTextView? {
      DebugInput.window?.firstResponder as? MessageTextView
    }

    private static var suggestions: ComposerSuggestions? { DebugComposer.current?.suggestions }

    /// What a menu item does to the text. The menus only reach a window that has the keyboard,
    /// which it has not while another app is in front.
    private static func edit(_ command: String) async {
      box?.tryToPerform(Selector((command)), with: nil)
      await pause(0.2)
    }

    /// A key with Command, handed to the window for the same reason.
    private static func chord(_ key: String, _ modifiers: NSEvent.ModifierFlags) async {
      guard let window = DebugInput.window,
        let event = NSEvent.keyEvent(
          with: .keyDown, location: .zero, modifierFlags: modifiers,
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: key, charactersIgnoringModifiers: key, isARepeat: false,
          keyCode: DebugInput.keyCodes[key] ?? 0)
      else { return }
      _ = window.performKeyEquivalent(with: event)
      await pause(0.2)
    }

    /// Typed one character at a time, as a keyboard would.
    private static func type(_ text: String) async {
      for _ in 0..<60 where box?.isEditable != true { await pause(0.05) }
      for character in text {
        box?.insertText(
          String(character), replacementRange: NSRange(location: NSNotFound, length: 0))
        await pause(0.03)
      }
      await pause(0.15)
    }

    /// Waits a moment for what a busy Mac or a server is slow to do.
    private static func expect(_ name: String, _ passes: @autoclosure () -> Bool) async {
      for _ in 0..<60 where !passes() { await pause(0.05) }
      let passed = passes()
      check(name, passed)
      if !passed {
        log(
          "selftest:      the box has “\(box?.raw ?? "no keyboard")”, says “\(box?.hints.placeholder ?? "")”, can be edited: \(box?.isEditable == true)"
        )
      }
    }

    private static func clear(_ model: AppModel) async {
      model.draft.text = ""
      await pause(0.2)
    }

    /// Runs with a clipboard of its own, and puts back what was copied before.
    private static func withClipboard(_ work: (NSPasteboard) async -> Void) async {
      let board = NSPasteboard.general
      let saved = (board.pasteboardItems ?? []).map { item -> NSPasteboardItem in
        let copy = NSPasteboardItem()
        for type in item.types {
          if let data = item.data(forType: type) { copy.setData(data, forType: type) }
        }
        return copy
      }
      await work(board)
      board.clearContents()
      if !saved.isEmpty { board.writeObjects(saved) }
    }

    static func composer(_ model: AppModel) async {
      model.newChat()
      model.draft = NewChatDraft()
      model.focusComposer += 1
      await pause(0.5)
      await expect("the message box has the keyboard on a new chat", composerFocused)
      await names(model)
      await undoing(model)
      await strayTyping(model)
      guard UserDefaults.standard.bool(forKey: "selftestSend") else {
        await clear(model)
        return
      }
      await pasting(model)
      await sending(model)
      await queueing(model)
      await dictating(model)
    }

    // MARK: Commands, skills and mentions

    private static func names(_ model: AppModel) async {
      let skill = SkillChoice.builtIn.skill
      await type("/")
      await pause(0.3)
      await expect("a slash offers commands and skills", suggestions?.highlight == "")
      await press(DebugInput.down, DebugInput.arrow)
      let first = suggestions?.highlight
      await expect("↓ chooses the first", first?.hasPrefix("/") == true)
      await press(DebugInput.down, DebugInput.arrow)
      await press(DebugInput.up, DebugInput.arrow)
      await expect("↑ goes back", suggestions?.highlight == first && model.draft.text == "/")
      await press(DebugInput.escape)
      await expect("Esc closes the list and keeps the text", suggestions?.highlight == nil)
      await expect("Esc leaves the box", composerFocused && model.draft.text == "/")

      await clear(model)
      await type("/" + skill.prefix(4))
      await press("\t")
      await expect("Tab takes the skill", model.draft.text == "/" + skill + " ")
      await expect("the skill is one mark", box?.marks == ["/" + skill])
      await expect("a skill alone says what to add", box?.hints.ghost == SkillChoice.builtIn.hint)
      await type("now")
      await expect("text follows it", model.draft.text == "/" + skill + " now" && box?.hints.ghost == nil)
      for _ in 0..<3 { await press(DebugInput.backspace) }
      await press(DebugInput.backspace)
      await expect("⌫ removes a mark in one go", model.draft.text.isEmpty)
      await edit("undo:")
      await expect("⌘Z brings it back", model.draft.text == "/" + skill + " ")
      await expect("⌘Z brings the mark back", box?.marks == ["/" + skill])

      await clear(model)
      await type("Ask @Jira about it")
      await expect("Jira is a mark in the text", box?.marks == ["@Jira"])
      box?.setSelectedRange(NSRange(location: 4, length: 0))
      await press(DebugInput.forwardDelete)
      await expect("⌦ removes it with its space", model.draft.text == "Ask about it")

      await clear(model)
      await type("See @\"src/app.ts\", then")
      await expect("a file is a mark", box?.marks == ["@\"src/app.ts\""])
      await withClipboard { board in
        box?.selectAll(nil)
        await edit("copy:")
        await expect(
          "⌘C copies the whole name", board.string(forType: .string) == "See @\"src/app.ts\", then")
      }
      await clear(model)
    }

    private static func undoing(_ model: AppModel) async {
      await type("one two")
      box?.setSelectedRange(NSRange(location: 3, length: 0))
      await pause(0.1)
      await type(" and")
      await expect("typing goes where the caret is", model.draft.text == "one and two")
      await edit("undo:")
      await expect("⌘Z undoes what was typed last", model.draft.text == "one two")
      await edit("undo:")
      await expect("⌘Z undoes what came before", model.draft.text.isEmpty)
      await edit("redo:")
      await edit("redo:")
      await expect("⇧⌘Z does it again", model.draft.text == "one and two")
      await press("\r", [.shift])
      await expect("⇧Return breaks the line", model.draft.text.contains("\n"))
      await clear(model)
    }

    private static func strayTyping(_ model: AppModel) async {
      await type("so")
      DebugInput.window?.makeFirstResponder(nil)
      await expect("the box can lose the keyboard", !composerFocused)
      // Posted, because only events from the queue pass the monitor that listens for them.
      await post("m")
      await expect("typing anywhere goes to the end of the box", model.draft.text == "som")
      await expect("the box takes the keyboard", composerFocused)
      await clear(model)
    }

    private static func post(_ key: String) async {
      guard let window = DebugInput.window else { return }
      for type in [NSEvent.EventType.keyDown, .keyUp] {
        if let event = NSEvent.keyEvent(
          with: type, location: .zero, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: key, charactersIgnoringModifiers: key, isARepeat: false,
          keyCode: 46)
        {
          NSApp.postEvent(event, atStart: false)
        }
      }
      await pause(0.3)
    }

    // MARK: With a made-up server

    private static func pasting(_ model: AppModel) async {
      let files = model.draftFiles
      await withClipboard { board in
        let long = String(repeating: "A line of a long text.\n", count: 400)
        board.clearContents()
        board.setString(long, forType: .string)
        await edit("paste:")
        await pause(1.2)
        await expect("a long paste becomes a file", files.entries.count == 1 && model.draft.text.isEmpty)
        await expect("it is uploaded at once", isReady(files.entries.first))
        if let entry = files.entries.first { files.remove(entry.id) }
        await chord("v", [.command, .shift])
        await expect(
          "⇧⌘V keeps it in the message",
          files.isEmpty && model.draft.text.hasPrefix("A line of a long text."))
        await clear(model)

        board.clearContents()
        board.setString("short", forType: .string)
        await edit("paste:")
        await expect("a short paste is text", model.draft.text == "short" && files.isEmpty)
        await clear(model)

        let image = NSImage(size: NSSize(width: 40, height: 30), flipped: false) { rect in
          NSColor.systemTeal.setFill()
          rect.fill()
          return true
        }
        board.clearContents()
        board.writeObjects([image])
        await edit("paste:")
        await pause(1.2)
        await expect("a picture is attached", files.entries.first?.file?.kind == "image")
        await expect("it is uploaded", isReady(files.entries.first))
      }
      files.add([PickedFile(name: "fail.txt", data: Data("Not this one.".utf8))])
      await pause(1)
      await expect("a refused upload says so", files.problem != nil && files.canRetry)
      await expect("nothing is sent with it", !model.canCreate)
      if let failed = files.entries.last { files.remove(failed.id) }
      await expect("without it, the files can go alone", model.canCreate)
    }

    private static func isReady(_ entry: ChatFiles.Entry?) -> Bool {
      if case .ready? = entry?.state { true } else { false }
    }

    private static func sending(_ model: AppModel) async {
      await type("Look at this")
      await press("\r")
      await expect("Return sends, and the box waits", model.creating)
      await pause(1.8)
      guard let chat = model.currentChat else { return await expect("the chat opens", false) }
      await expect("the chat opens, with an empty box", model.draft.text.isEmpty && chat.draft.isEmpty)
      await expect("the files went with it", model.draftFiles.isEmpty)
      await expect("the box has the keyboard there", composerFocused)
      await expect("the chat is at work", chat.isLive)

      await type("/st")
      await pause(0.2)
      await press("\r")
      await pause(0.6)
      await expect("/stop stops it", chat.task?.status == "cancelled" && chat.draft.isEmpty)
      await press("\r")
      await expect("Return resumes nothing by itself", chat.sending == nil)

      model.open("00000000-0000-4000-8000-000000000001")
      await pause(1.2)
      guard let done = model.currentChat else { return }
      await expect("a suggestion waits in the empty box", box?.hints.placeholder == done.offers.prompt)
      await press("\t")
      await expect("Tab takes it", done.draft == done.offers.prompt)
      await edit("undo:")
      await expect("⌘Z gives it back", done.draft.isEmpty)
      await press(DebugInput.escape)
      await expect("Esc dismisses it", box?.hints.placeholder == "Send a message…")

      model.open("00000000-0000-4000-8000-000000000009")
      await pause(1)
      guard let refusing = model.currentChat else { return }
      await type("Hello?")
      await press("\r")
      await pause(1.2)
      await expect("a refused message stays", refusing.draft == "Hello?" && refusing.sendError != nil)
      refusing.draft = ""
      refusing.sendError = nil
    }

    private static func queueing(_ model: AppModel) async {
      model.open("00000000-0000-4000-8000-000000000002")
      await pause(1)
      guard let chat = model.currentChat else { return }
      let waiting = chat.activity.queuedMessages.count
      await expect("messages wait in line", waiting == 2)
      await expect("the box says how to queue", box?.hints.placeholder == "⌘↵ to queue")
      await type("And this one")
      await chord("\r", [.command])
      await pause(1.2)
      await expect("⌘Return queues", chat.activity.queuedMessages.count == waiting + 1)
      guard let last = chat.activity.queuedMessages.last else { return }
      await type("half a thought")
      chat.beginEdit(last)
      await pause(0.4)
      await expect("a queued message is edited in the box", box?.raw == "And this one" && composerFocused)
      await type(", please")
      await press(DebugInput.escape)
      await pause(0.3)
      await expect("Esc gives the draft back", chat.editingQueued == nil && box?.raw == "half a thought")
      // The box is another one each time, and takes the keyboard however late it gets there.
      var lost = 0
      for _ in 0..<15 {
        chat.beginEdit(last)
        await pause(0.12)
        if !composerFocused { lost += 1 }
        chat.cancelEdit()
        model.focusComposer += 1
        await pause(0.12)
        if !composerFocused { lost += 1 }
      }
      check("each box takes the keyboard (\(lost) of 30 did not)", lost == 0)
      chat.beginEdit(last)
      await pause(0.4)
      await type(", please")
      await press("\r")
      await pause(1)
      await expect(
        "Return saves it", chat.activity.queuedMessages.last?.text == "And this one, please")
      await chat.steerQueued(last.seq)
      await pause(0.5)
      await expect("steering sends it now", chat.activity.queuedMessages.count == waiting)
      chat.draft = ""
    }

    /// Someone who hums, so nothing is ever recorded in a test.
    private final class Humming: SpeechSource {
      private var timer: Timer?

      init(_ onAudio: @escaping (Data, Double) -> Void) {
        timer = Timer.scheduledTimer(withTimeInterval: Speech.piece, repeats: true) { _ in
          let samples = (0..<1920).map { sin(Float($0) / 20) * 0.2 }
          onAudio(Speech.pcm(samples, from: 24_000, to: 24_000), Speech.loudness(samples))
        }
      }

      func finish() async { close() }
      func close() {
        timer?.invalidate()
        timer = nil
      }
    }

    private static func dictating(_ model: AppModel) async {
      let open = Dictation.open
      Dictation.open = { _, onAudio, _ in Humming(onAudio) }
      defer { Dictation.open = open }
      let heard = "please fix the header in @\"src/app.ts\" and run it again"

      model.newChat()
      await pause(0.6)
      // Until its own box has the keyboard, words would go to the page before.
      await expect(
        "the new chat has the keyboard",
        box?.hints.placeholder == "Describe a task or ask a question")
      await type("First")
      await expect("it takes what is typed", model.draft.text == "First")
      guard let composer = DebugComposer.current else { return }
      let dictation = composer.dictation
      composer.dictate()
      await pause(0.9)
      await expect("dictation starts", dictation.phase == .recording)
      await expect("the words come in as they are said", model.draft.text.hasPrefix("First please"))
      await expect("the text cannot be edited meanwhile", box?.isEditable == false)
      await press(DebugInput.escape)
      await expect("Esc stops listening", dictation.phase == .finishing)
      await pause(1.2)
      await expect("the last words follow", model.draft.text == "First " + heard)
      await expect("a spoken file is a mark", box?.marks == ["@\"src/app.ts\""])
      await expect("the box can be edited again", dictation.phase == .idle && box?.isEditable == true)
      await edit("undo:")
      await expect("⌘Z takes out all that was said", model.draft.text == "First")
      await clear(model)

      composer.dictate()
      await pause(0.8)
      await press("\r")
      await expect("Return waits for the last words", dictation.sending && !model.creating)
      await pause(0.75)
      await expect("and then sends them", model.creating)
      await pause(1.8)
      await expect("the chat has what was said", model.currentChat?.task?.prompt == heard)
    }

    // MARK: Photographs

    /// `-snapshotCompose files|dictate|drop|preview|echo` puts the message box in a state that a
    /// script cannot type: all of it made up, and nothing of it sent. Files are uploaded and
    /// words dictated, so these too are for a made-up server.
    static func stage(_ model: AppModel) async {
      guard let what = UserDefaults.standard.string(forKey: "snapshotCompose") else { return }
      // The page it is for has to be there first.
      await pause(1.5)
      let files = model.currentChat?.files ?? model.draftFiles
      switch what {
      case "files", "preview", "drop":
        files.add([
          PickedFile(name: "photo.png", data: picture()),
          PickedFile(name: "Quarterly report.pdf", data: document()),
          PickedFile(
            name: "numbers.csv", data: Data("month,visits\nJanuary,1200\nFebruary,1810\n".utf8)),
          PickedFile(name: "fail.ts", data: Data("export const answer = 42;\n".utf8)),
        ])
        files.addText(String(repeating: "A line of a long text. ", count: 40))
        await pause(2.5)
        files.dropping = what == "drop"
        let shown = UserDefaults.standard.integer(forKey: "snapshotFile")
        if what == "preview", files.entries.indices.contains(shown),
          let file = files.entries[shown].file
        {
          model.filePreview = FilePreview(file: file)
        }
      case "dictate":
        Dictation.open = { _, onAudio, _ in Humming(onAudio) }
        DebugComposer.current?.dictate()
      default: break
      }
    }

    private static func picture() -> Data {
      let image = NSImage(size: NSSize(width: 640, height: 480), flipped: false) { rect in
        NSGradient(starting: .systemTeal, ending: .systemIndigo)?.draw(in: rect, angle: 60)
        NSColor.white.setFill()
        NSBezierPath(ovalIn: NSRect(x: 380, y: 280, width: 120, height: 120)).fill()
        return true
      }
      return image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:))?
        .representation(using: .png, properties: [:]) ?? Data()
    }

    private static func document() -> Data {
      let data = NSMutableData()
      var page = CGRect(x: 0, y: 0, width: 612, height: 792)
      guard let consumer = CGDataConsumer(data: data),
        let context = CGContext(consumer: consumer, mediaBox: &page, nil)
      else { return Data() }
      context.beginPDFPage(nil)
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
      ("Quarterly report" as NSString).draw(
        at: NSPoint(x: 60, y: 690), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 34)])
      ("Visits went up in every month of the quarter." as NSString).draw(
        at: NSPoint(x: 60, y: 650), withAttributes: [.font: NSFont.systemFont(ofSize: 18)])
      NSGraphicsContext.restoreGraphicsState()
      context.endPDFPage()
      context.closePDF()
      return data as Data
    }
  }
#endif
