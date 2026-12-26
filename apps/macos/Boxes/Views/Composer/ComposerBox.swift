import AppKit
import SwiftUI

/// The last button of a message box, in the state its page is in.
struct ComposerAction {
  /// The send button's name.
  var label = "Send"
  /// The message, without the space around it.
  var text = ""
  /// A message is on its way. What can be stopped offers that at once, as if it had arrived.
  var busy = false
  var disabled = false
  /// Sending goes on with a cancelled task.
  var resume = false
  var canSend = false
  var onStop: (() -> Void)?
  /// It was asked to stop and has not yet.
  var stopping = false
}

/// Under the message box: where the chat works, and how.
struct ComposerFooter<Place: View>: View {
  var settings: AnyView?
  var contextMeter: AgentContext?
  @ViewBuilder var place: () -> Place

  var body: some View {
    HStack(spacing: 12) {
      HStack(spacing: 4) { place() }
      Spacer(minLength: 0)
      HStack(spacing: 4) {
        if let settings { settings }
        if let contextMeter { ContextMeter(context: contextMeter) }
      }
      .layoutPriority(1)
    }
    .padding(.horizontal, 6)
    .padding(.top, 4)
    .frame(minHeight: 34)
    .font(.app(13))
  }
}

/// The message box: the text, what can be put in it, and the buttons beside or below. What the
/// page wants to say about the message sits under it. Follows the web app's `composer-dock.tsx`.
struct ComposerBox<Footer: View>: View {
  /// Text to take over with Tab, shown while the box is empty.
  struct Suggestion {
    var text: String
    var dismiss: () -> Void
  }

  @Binding var text: String
  var placeholder: String
  var focusToken: Int
  var isEnabled = true
  /// Called on Return or the send button. Check whether sending is allowed first.
  var onSubmit: () -> Void
  var onQueue: (() -> Void)?
  /// Returns whether Escape did something here.
  var onEscape: (() -> Bool)?
  /// One row, with the buttons beside the text: for a chat that is under way.
  var slim = false
  /// Its message is on the way.
  var isReadOnly = false
  /// The chat is still being read, and what the empty box should say is not known yet.
  var settling = false
  /// The text box's name, such as "Message the agents".
  var label = "Message"
  var suggestion: Suggestion?
  var commands: [SlashCommand]?
  /// The files that can be named here.
  var scope: FileScope?
  /// Plugins and skills can be named here.
  var plugins = false
  /// The files that go with the message.
  var files: ChatFiles?
  /// The send button. With it, the message can be dictated.
  var action: ComposerAction?
  /// It can be dictated also without a send button of its own.
  var dictates = false
  /// The card on top of the box, such as the messages waiting in line.
  var card: AnyView?
  /// Under the box on the left: where the chat works, such as its project.
  var place: AnyView?
  /// Under the box on the right: how it works, such as the model.
  var settings: AnyView?
  /// How full the agent's context is, after the settings.
  var contextMeter: AgentContext?
  /// More controls in the box, before the microphone and the send button.
  @ViewBuilder var footer: () -> Footer

  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var height: CGFloat = 0
  @State private var focused = false
  @State private var top: CGFloat = 400
  @State private var field = ComposerField()
  @State private var suggestions = ComposerSuggestions()
  @State private var dictation = Dictation()
  @State private var latest = Latest()

  /// What a dictated message is sent with, once its last words are in: the page's own actions
  /// can have changed by then.
  private final class Latest {
    var submit: () -> Void = {}
    var queue: (() -> Void)?
  }

  /// The height of the buttons in the box, and of its first line beside them.
  private static var control: CGFloat { 28 }

  private var editable: Bool { isEnabled && !isReadOnly }
  private var isEmpty: Bool { FileReading.isBlank(text) }

  private var context: ComposerSuggestions.Context {
    .init(
      text: text, commands: commands, files: scope, plugins: plugins,
      editable: editable && !dictation.isOn, skills: model.library.skills,
      statuses: model.library.plugins, catalog: model.catalog,
      catalogFailed: model.catalogError != nil)
  }

  private var hint: Suggestion? {
    text.isEmpty && editable && files?.isEmpty != false && !dictation.isOn ? suggestion : nil
  }

  private var rate: Int? {
    action == nil && !dictates ? nil : model.catalog?.transcription?.sampleRate
  }

  var body: some View {
    let context = context
    let shown = suggestions.shown(context)
    let _ = remember()
    VStack(alignment: .leading, spacing: 0) {
      if let card {
        card
          .overlay(alignment: .top) { Rectangle().fill(palette.input.color).frame(height: 1) }
          .overlay(alignment: .leading) { Rectangle().fill(palette.input.color).frame(width: 1) }
          .overlay(alignment: .trailing) { Rectangle().fill(palette.input.color).frame(width: 1) }
          .padding(.horizontal, 12)
      }
      box(shown)
        .anchorPreference(key: SnowLedge.self, value: .bounds) { $0 }
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(Floating.space)).minY } action: {
          top = $0
        }
        .overlay(alignment: .top) {
          if shown.isOpen {
            NameList(
              shown: shown, room: min(384, top - 16), inset: 8,
              onPoint: { suggestions.point(at: $0) }, onRun: { run($0) },
              onLeave: { suggestions.close() }
            )
            // Without a height of its own, all of it is above the box.
            .frame(height: 0, alignment: .bottom)
            .offset(y: -8)
          }
        }
      // Drawn after the box, so the tips of its controls lie over it.
      underneath(context, open: shown.isOpen)
    }
    .accessibilityElement(children: .contain)
    .onChange(of: needs, initial: true) { _, needs in fetch(needs) }
    .onChange(of: text) { _, text in dictation.changed(text) }
    .onChange(of: editable) { _, editable in if !editable { dictation.settle() } }
    .onChange(of: focused) { _, focused in
      if focused { suggestions.focused() }
    }
    .onChange(of: files?.entries.count ?? 0) { before, count in
      if count > before { field.focus() }
    }
    .onChange(of: dictation.isOn) { _, on in
      // Ready to be corrected, right after the words that were just said.
      if !on, field.isFocused { field.focus(at: NSMaxRange(dictation.range(in: text))) }
    }
    .onDisappear { dictation.settle() }
    #if DEBUG
      .onAppear {
        DebugComposer.current = .init(
          dictation: dictation, suggestions: suggestions, dictate: startDictating)
      }
    #endif
  }

  private func remember() {
    latest.submit = onSubmit
    latest.queue = onQueue
  }

  // MARK: The box

  @ViewBuilder
  private func box(_ shown: ComposerSuggestions.Shown) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      if let files {
        FileTray(files: files, disabled: !editable, move: mover)
      }
      if slim {
        HStack(alignment: .bottom, spacing: 0) {
          if let files { FileButton(files: files, disabled: !editable) }
          input(inset: NSSize(width: 8, height: 4), least: Self.control)
          HStack(spacing: 4) { buttons(shown) }
        }
        .padding(6)
      } else {
        input(inset: NSSize(width: 14, height: 12), least: 72)
        HStack(spacing: 4) {
          if let files, !shown.isOpen { FileButton(files: files, disabled: !editable) }
          if shown.isOpen { SuggestionKeys() }
          Spacer(minLength: 0)
          buttons(shown, keys: false)
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 8)
        .frame(minHeight: 36)
      }
      if let problem = dictation.problem(in: text) {
        Text(problem)
          .font(.app(13))
          .foregroundStyle(palette.negative.color)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 12)
          .padding(.bottom, 10)
      }
    }
    .background(palette.composer.color, ignoresSafeAreaEdges: [])
    .overlay {
      Rectangle().strokeBorder(
        focused ? palette.ring.color.opacity(0.6) : palette.input.color, lineWidth: 1)
    }
    .animation(.quick, value: focused)
  }

  private func input(inset: NSSize, least: CGFloat) -> some View {
    let hint = hint
    let suggestions = suggestions
    return ComposerTextView(
      text: $text,
      height: $height,
      focused: $focused,
      focusToken: focusToken,
      field: field,
      placeholder: settling ? "" : hint?.text ?? placeholder,
      suggested: hint != nil,
      ghost: suggestions.ghost(context),
      label: label,
      inset: inset,
      palette: palette,
      isEnabled: isEnabled,
      isReadOnly: isReadOnly,
      mentions: { suggestions.mentions(context) },
      dictated: dictated,
      files: files,
      onKey: key,
      onTypeOver: {
        guard dictation.phase == .finishing, !dictation.sending else { return false }
        dictation.settle()
        return true
      },
      onCaret: { suggestions.moved(to: $0, context) },
      onEdit: { suggestions.edited($0, caret: $1, context) }
    )
    .frame(height: min(max(height, least), tallest))
    .opacity(isEnabled ? 1 : 0.5)
  }

  /// It scrolls from here on: a good part of the window at most.
  private var tallest: CGFloat {
    let window = field.view?.window?.frame.height ?? 800
    return min(256, max(72, window * 0.4))
  }

  private var dictated: ComposerTextView.Dictated? {
    guard dictation.isOn else { return nil }
    return .init(
      range: dictation.range(in: text),
      placeholder: dictation.isListening ? "Listening…" : "Transcribing…",
      live: dictation.isListening)
  }

  @ViewBuilder
  private func buttons(_ shown: ComposerSuggestions.Shown, keys: Bool = true) -> some View {
    if shown.isOpen {
      if keys { SuggestionKeys().padding(.trailing, 4) }
      Button {
        if let active = shown.active { run(active) }
      } label: {
        HStack(spacing: 6) {
          Text(shown.verb)
          Image(systemName: "return").font(.system(size: 11, weight: .medium))
        }
      }
      .buttonStyle(.app(.primary, height: Self.control, padding: 10, fontSize: 13))
      .disabled(shown.active == nil)
    } else {
      if dictation.isListening {
        Waveform(dictation: dictation).frame(width: slim ? 128 : nil).padding(.horizontal, 4)
      } else {
        footer()
      }
      if rate != nil {
        MicrophoneButton(dictation: dictation, disabled: !dictation.isOn && !editable) {
          startDictating()
        }
      }
      if let action {
        ActionButton(
          action: action, files: files?.isEmpty == false, dictating: dictation.isOn,
          transcribing: dictation.sending, canSend: canSend(action)
        ) {
          submit(queue: false)
        }
      }
    }
  }

  private func canSend(_ action: ComposerAction) -> Bool {
    if dictation.sending { return false }
    // There will be words to send, even where none have come in yet.
    if dictation.isSpeaking && action.text.isEmpty { return !action.busy && !action.disabled }
    return action.canSend
  }

  // MARK: Under the box

  @ViewBuilder
  private func underneath(_ context: ComposerSuggestions.Context, open: Bool) -> some View {
    let unconnected = open ? [] : suggestions.unconnected(context)
    if slim || place != nil || settings != nil || contextMeter != nil || !unconnected.isEmpty {
      ComposerFooter(settings: settings, contextMeter: contextMeter) {
        if let place { place }
        ForEach(unconnected) { plugin in
          Button {
            model.openSettings(.plugins)
          } label: {
            HStack(spacing: 6) {
              JiraLogo(size: 13, brand: true)
              Text("Connect \(Text("Jira").foregroundStyle(MentionLook.jiraBlue(palette).color))\(plugin.demo == true ? " demo" : "")")
            }
          }
          .buttonStyle(.app(.outline, height: 24, padding: 8, fontSize: 13))
          .help("Open plugin settings")
        }
      }
    }
  }

  // MARK: Keys

  private func key(_ key: ComposerTextView.Key) -> Bool {
    if dictation.isOn {
      switch key {
      case .escape: dictation.stop()
      case .enter(let command, let again): return enter(command: command, again: again)
      default: return false
      }
      return true
    }
    let shown = suggestions.shown(context)
    if shown.isOpen {
      switch key {
      case .up: suggestions.step(-1, shown)
      case .down: suggestions.step(1, shown)
      case .enter(_, let again): if !again, let active = shown.active { run(active) }
      case .escape: suggestions.close()
      case .tab:
        guard let active = shown.active, shown.mentions || active.starts else { return false }
        run(active)
      }
      return true
    }
    switch key {
    case .tab:
      guard let hint else { return false }
      fill(hint.text)
      return true
    case .escape:
      if let hint {
        hint.dismiss()
        return true
      }
      return isReadOnly ? false : onEscape?() ?? false
    case .enter(let command, let again): return enter(command: command, again: again)
    case .up, .down: return false
    }
  }

  private func enter(command: Bool, again: Bool) -> Bool {
    if again { return true }
    let said = !isEmpty || files?.isEmpty == false || dictation.isSpeaking
    // With nothing to say, ⌘Return is for what the page itself suggests.
    guard said, !isReadOnly else { return false }
    submit(queue: command)
    return true
  }

  private func submit(queue: Bool) {
    let queue = queue && onQueue != nil
    if dictation.send(queue: queue) { return }
    if queue { onQueue?() } else { onSubmit() }
  }

  // MARK: Suggestions

  /// Fills the box as if the text had been typed.
  private func fill(_ next: String) {
    let end = next.utf16.count
    suggestions.filled(caret: end)
    field.fill(next, caret: end)
  }

  private func run(_ choice: ComposerSuggestions.Choice) {
    switch choice {
    case .command(let command):
      guard choice.enabled else { return }
      if choice.starts {
        fill(command.name + " ")
        break
      }
      suggestions.close()
      text = ""
      command.run()
      return
    case .skill(let skill): fill("/" + skill.skill + " ")
    case .file, .plugin:
      guard let query = suggestions.query(context),
        let (next, caret) = ComposerSuggestions.insert(choice, for: query, in: text)
      else { return }
      var browsing = false
      if case .file(let file) = choice { browsing = file.repository }
      suggestions.filled(caret: caret, open: browsing)
      field.fill(next, caret: caret)
    }
    if !field.isFocused { field.focus(at: suggestions.caret) }
  }

  /// What has to be read for the suggestions on show.
  private struct Needs: Equatable {
    var skills = false
    var plugins = false
    var search: String?
    var scope: FileScope?
    var catalog = false
  }

  private var needs: Needs {
    var needs = Needs()
    let context = context
    let query = suggestions.query(context)
    if plugins {
      needs.skills = text.drop(while: \.isWhitespace).hasPrefix("/")
      needs.plugins =
        query.map { "jira".hasPrefix($0.text.lowercased()) } == true
        || suggestions.mentions(context).contains { $0.kind == .jira }
    }
    needs.search = query?.text
    needs.scope = scope
    needs.catalog = model.catalog != nil
    return needs
  }

  private func fetch(_ needs: Needs) {
    if needs.skills, model.library.skills == nil { Task { await model.library.loadSkills() } }
    if needs.plugins, model.library.plugins == nil { Task { await model.library.loadPlugins() } }
    if let search = needs.search, let scope = needs.scope {
      suggestions.files.load(scope, search, catalog: model.catalog, client: model.client)
    } else {
      suggestions.files.rest()
    }
  }

  // MARK: Dictating and files

  private func startDictating() {
    guard let rate, editable else { return }
    let caret = field.caret ?? text.utf16.count
    field.focus(at: caret)
    suggestions.close()
    let binding = $text
    let latest = latest
    dictation.start(
      .init(
        text: { binding.wrappedValue }, write: { binding.wrappedValue = $0 },
        send: { queue in if queue, let later = latest.queue { later() } else { latest.submit() } },
        client: model.client, rate: rate, sources: scope?.spoken ?? []),
      at: caret)
  }

  /// Moves a pasted text into the message. Nil when it will not fit.
  private func mover(_ entry: ChatFiles.Entry) -> (() -> Void)? {
    guard let pasted = entry.file?.text, let files else { return nil }
    let kept = String(text.reversed().drop(while: \.isWhitespace).reversed())
    let next = kept.isEmpty ? pasted : kept + "\n\n" + pasted
    guard next.utf16.count <= ComposerTextView.maxLength else { return nil }
    return {
      files.remove(entry.id)
      field.fill(next, caret: next.utf16.count)
      suggestions.filled(caret: next.utf16.count)
      field.focus()
    }
  }
}

/// The square send button at the end of a message box.
struct SendButton: View {
  var busy = false
  var stop = false
  var label = "Send message"
  var action: () -> Void

  var body: some View {
    Button(action: action) {
      if busy {
        Spinner(size: 14)
      } else {
        Image(systemName: stop ? "stop.fill" : "arrow.up")
          .font(.system(size: stop ? 11 : 14, weight: .semibold))
      }
    }
    .buttonStyle(.icon(.primary, size: 28))
    .help(label)
    .accessibilityLabel(label)
  }
}

/// Send, resume a cancelled task, or stop one that is working. Follows `composer-action.tsx`.
private struct ActionButton: View {
  let action: ComposerAction
  /// Files are attached, which can go without words.
  let files: Bool
  /// Words are coming, so this is already the button they will need.
  let dictating: Bool
  /// The message is sent once its last words are in.
  let transcribing: Bool
  let canSend: Bool
  let send: () -> Void

  private var stops: Bool {
    action.onStop != nil
      && (action.busy || action.stopping
        || (action.text.isEmpty && !action.disabled && !action.resume && !dictating
          && !transcribing))
  }

  var body: some View {
    if stops {
      Button {
        // The second click of a double click on Send lands here. Only a mouse event may be
        // asked how many it was.
        let event = NSApp.currentEvent
        let mouse = event?.type == .leftMouseUp || event?.type == .leftMouseDown
        if !mouse || (event?.clickCount ?? 0) < 2 { action.onStop?() }
      } label: {
        Image(systemName: "stop.fill").font(.system(size: 12))
      }
      .buttonStyle(.icon(size: 28))
      .disabled(action.stopping)
      .help("Stop task (⌘.)")
      .accessibilityLabel("Stop task")
    } else if action.resume {
      Button(action: send) {
        HStack(spacing: 6) {
          if action.busy || transcribing {
            Spinner(size: 13)
          } else {
            Image(systemName: "play").font(.system(size: 11, weight: .semibold))
          }
          Text(action.text.isEmpty && !files && !dictating ? "Resume task" : "Send and resume")
        }
      }
      .buttonStyle(.app(.primary, height: 28, padding: 10, fontSize: 13))
      .disabled(!canSend)
    } else {
      Button(action: send) {
        if action.busy || transcribing {
          Spinner(size: 14)
        } else {
          Image(systemName: "arrow.up").font(.system(size: 14, weight: .semibold))
        }
      }
      .buttonStyle(.icon(.primary, size: 28))
      .disabled(!canSend)
      .help(action.label)
      .accessibilityLabel(action.label)
    }
  }
}

#if DEBUG
  /// The message box on screen, for the self-test and photographs.
  @MainActor
  struct DebugComposer {
    static var current: DebugComposer?
    var dictation: Dictation
    var suggestions: ComposerSuggestions
    /// As the microphone button would.
    var dictate: () -> Void
  }
#endif
