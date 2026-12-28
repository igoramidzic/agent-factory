import SwiftUI

// What was said in a chat, by the person and by the agent, and what stands under it. Follows
// the web app's `components/message.tsx`, `sent-text.tsx` and `model-change.tsx`.

private struct CopyMessage: View {
  let text: String
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    Button {
      model.copyFormatted(text, as: "Message")
    } label: {
      Image(systemName: "doc.on.doc")
        .font(.system(size: 11))
        .foregroundStyle(palette.mutedForeground.color)
    }
    .buttonStyle(.icon(size: 24))
    .help("Copy message")
    .accessibilityLabel("Copy message")
  }
}

private struct MessageTime: View {
  let at: String
  @Environment(\.palette) private var palette

  var body: some View {
    Text(Format.time(at)).font(.mono(11)).foregroundStyle(palette.mutedForeground.color)
  }
}

/// Under what the agent said.
struct ReplyFooter: View {
  let at: String
  let text: String
  /// The event that ended the response, which can then be rated.
  var seq: Int?
  /// The message is under the pointer.
  let hovering: Bool

  var body: some View {
    HStack(spacing: 4) {
      CopyMessage(text: text).padding(.leading, -6)
      if let seq { RateResponse(seq: seq) }
      MessageTime(at: at).opacity(hovering ? 1 : 0)
    }
    .frame(height: 24)
    .animation(.quick, value: hovering)
  }
}

/// What the person said: a card on the right, with when and a copy button under it on hover.
/// Their own messages are plain from their side of the chat, so only others are named.
struct MessageBubble<Content: View, Files: View>: View {
  /// Who wrote it, when not the reader.
  var name: String?
  var at: String?
  var pending = false
  /// What copying the message gives.
  var copy: String?
  /// Only files were sent.
  var blank = false
  @ViewBuilder var content: () -> Content
  @ViewBuilder var files: () -> Files
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    VStack(alignment: .trailing, spacing: 6) {
      if let name {
        Text(name).font(.app(12, .medium)).foregroundStyle(palette.mutedForeground.color)
      }
      files()
      if !blank {
        content()
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(palette.card.color, ignoresSafeAreaEdges: [])
          .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
      }
      HStack(spacing: 4) {
        if let at { MessageTime(at: at) }
        if let copy { CopyMessage(text: copy).padding(.trailing, -6) }
      }
      .frame(height: 24)
      .opacity(hovering ? 1 : 0)
      .animation(.quick, value: hovering)
    }
    .opacity(pending ? 0.6 : 1)
    .padding(.top, 12)
    .containerRelativeWidth(0.8)
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
  }
}

extension MessageBubble where Files == EmptyView {
  init(
    name: String? = nil, at: String? = nil, pending: Bool = false, copy: String? = nil,
    @ViewBuilder content: @escaping () -> Content
  ) {
    self.init(
      name: name, at: at, pending: pending, copy: copy, content: content, files: { EmptyView() })
  }
}

/// Held to the right, and no wider than a share of the room there is.
private struct ShareOfWidth: SwiftUI.Layout {
  let share: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: LayoutSubviews, cache: inout ()) -> CGSize {
    let width = proposal.width.map { $0.isFinite ? ($0 * share).rounded() : $0 }
    let size = subviews.first?.sizeThatFits(.init(width: width, height: nil)) ?? .zero
    return CGSize(width: proposal.replacingUnspecifiedDimensions(by: size).width, height: size.height)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: LayoutSubviews, cache: inout ()
  ) {
    subviews.first?.place(
      at: CGPoint(x: bounds.maxX, y: bounds.minY), anchor: .topTrailing,
      proposal: .init(width: (bounds.width * share).rounded(), height: nil))
  }
}

extension View {
  fileprivate func containerRelativeWidth(_ share: CGFloat) -> some View {
    ShareOfWidth(share: share) { self }
  }
}

/// A message as it was written, with the chips it had in the message box.
struct SentText: View {
  let text: String
  /// Shown formatted. Otherwise line for line, as it was typed.
  var formatted = true
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let mentions = Mentions.all(in: text, plans: true, hasSkill: model.hasSkill)
    let links = TextLinks(mentions: mentions)
    Group {
      if formatted {
        MarkdownView(text: TextLinks.marked(text, mentions), hugging: true, links: links)
          .equatable()
      } else {
        InlineMarkdown.plain(text, size: 15, palette: palette, mentions: mentions)
          .font(.app(15))
          .lineSpacing(4.5)
          .foregroundStyle(palette.foreground.color)
          .textSelection(.enabled)
      }
    }
    .task(id: Mentions.command(in: text)) {
      // Whether a name it starts with is a skill is only known from the person's own.
      if let name = Mentions.command(in: text), name != BuiltInSkill.name, name != "plan",
        model.library.skills == nil
      {
        await model.library.loadSkills()
      }
    }
  }
}

/// What the person sent, or something wrote in their place.
struct SentRow: View {
  let sent: SentMessage
  let at: String
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let other = sent.automatic || sent.fromParent
    VStack(spacing: 0) {
      if let change = sent.modelChange { ModelChangeLine(change: change) }
      if let effort = sent.effortChange { EffortChangeLine(change: effort) }
      MessageBubble(
        name: sent.automatic ? "MR automation" : sent.fromParent ? "From the main chat" : nil,
        at: at, copy: sent.text.isEmpty ? nil : sent.text,
        blank: sent.text.isEmpty && sent.sideChatId == nil
      ) {
        VStack(alignment: .leading, spacing: 8) {
          if let side = sent.sideChatId {
            Button {
              model.openPanel(.sideChat, side)
            } label: {
              Label("From side chat", systemImage: "bubble.left")
                .font(.app(12, .medium))
                .foregroundStyle(palette.mutedForeground.color)
            }
            .buttonStyle(.plain)
          }
          if !sent.text.isEmpty {
            if other {
              MarkdownView(text: sent.text, hugging: true).equatable()
            } else {
              SentText(text: sent.text)
            }
          }
        }
      } files: {
        if let files = sent.files { SentFiles(files: files) }
      }
    }
  }
}

/// The request as asked: a few lines, the rest a click away.
struct RequestText: View {
  let text: String
  /// Written in the message box, so its mentions are chips.
  var sent = false
  @Environment(\.palette) private var palette
  @State private var open = false
  @State private var whole: CGFloat = 0
  @State private var shown: CGFloat = 0

  private var words: some View {
    SentText(text: text, formatted: false)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Group {
        if sent {
          words
        } else {
          Text(text)
            .font(.app(15))
            .lineSpacing(4.5)
            .foregroundStyle(palette.foreground.color)
            .textSelection(.enabled)
        }
      }
      .lineLimit(open ? nil : 5)
      .fixedSize(horizontal: false, vertical: true)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shown = $0 }
      .background(alignment: .topLeading) {
        // The same without a limit, only to know whether there is more.
        Text(text)
          .font(.app(15))
          .lineSpacing(4.5)
          .fixedSize(horizontal: false, vertical: true)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { whole = $0 }
          .hidden()
      }
      if open || whole > shown + 8 {
        Button(open ? "Show less" : "Show more") { open.toggle() }
          .buttonStyle(.plain)
          .font(.app(15))
          .underline()
          .foregroundStyle(palette.mutedForeground.color)
      }
    }
  }
}

/// The request that opened the chat.
struct PromptBubble: View {
  let task: TaskDto
  var files: MessageFiles?
  @Environment(\.palette) private var palette

  private var name: String? {
    // A sub-agent's request is the brief its chat's agent wrote for it.
    if task.agent != nil { return "From the main chat" }
    switch task.startSource {
    case "automatic": return "MR automation"
    case "mcp": return "You via MCP"
    default: return nil
    }
  }

  private var copied: String? {
    guard !task.prompt.isEmpty else { return nil }
    guard let suggestion = task.suggestion else { return task.prompt }
    let sources = suggestion.sources.map { source in
      let name = source.url.map { "[\(source.title)](<\($0)>)" } ?? source.title
      return "> " + ([name] + (source.body?.components(separatedBy: "\n") ?? []))
        .joined(separator: "\n> ")
    }
    return ([task.prompt, suggestion.reason] + sources).joined(separator: "\n\n")
  }

  var body: some View {
    MessageBubble(
      name: name, at: task.createdAt, copy: copied,
      blank: task.prompt.isEmpty && task.suggestion == nil
    ) {
      VStack(alignment: .leading, spacing: 12) {
        if !task.prompt.isEmpty {
          RequestText(
            text: task.prompt, sent: task.agent == nil && task.startSource != "automatic")
        }
        if let suggestion = task.suggestion { SuggestionDetails(suggestion: suggestion) }
      }
    } files: {
      if let files { SentFiles(files: files) }
    }
  }
}

/// Why a chat was suggested and what it is about, under the message that started it. All of it
/// is shown as written, since other people's words are in it.
private struct SuggestionDetails: View {
  let suggestion: TaskDto.Suggestion
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Hairline()
      Text(suggestion.reason)
        .font(.app(14))
        .foregroundStyle(palette.foreground.color)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
      ForEach(Array(suggestion.sources.enumerated()), id: \.offset) { _, source in
        VStack(alignment: .leading, spacing: 4) {
          if let url = source.url.flatMap(URL.init(string:)) {
            Link(destination: url) {
              HStack(spacing: 4) {
                Text(source.title).lineLimit(1).truncationMode(.tail)
                Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .medium))
              }
            }
            .buttonStyle(.plain)
          } else {
            Text(source.title).lineLimit(1).truncationMode(.tail)
          }
          if source.kind == "comment", let body = source.body, !body.isEmpty {
            RequestText(text: body)
          }
        }
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.leading, 12)
        .overlay(alignment: .leading) {
          Rectangle().fill(palette.border.color).frame(width: 2)
        }
      }
    }
  }
}

// MARK: - Settings that changed

struct ModelChangeLine: View {
  let change: ModelChange
  /// It takes effect with the next message.
  var pending = false
  @Environment(\.palette) private var palette
  @State private var explained = false

  var body: some View {
    let from = modelName(change.from)
    let to = modelName(change.to)
    // Two versions can go by one name.
    let before = from == to ? change.from : from
    let after = from == to ? change.to : to
    HStack(spacing: 16) {
      Hairline()
      HStack(spacing: 8) {
        Image(systemName: "shippingbox").font(.system(size: 12))
        Text(
          pending
            ? "Switching from \(before) to \(after) with your next message."
            : "Model changed from \(before) to \(after).")
        Button {
          explained.toggle()
        } label: {
          Image(systemName: "info.circle").font(.system(size: 12)).frame(width: 22, height: 22)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("About switching models")
        .help(Self.explanation)
        .floating(isPresented: $explained, id: "model-change-\(change.from)-\(change.to)",
          placement: .above(.center)
        ) {
          Text(Self.explanation)
            .font(.app(12))
            .multilineTextAlignment(.center)
            .foregroundStyle(palette.foreground.color)
            .padding(10)
            .frame(width: 288)
        }
      }
      .fixedSize()
      Hairline()
    }
    .font(.app(14))
    .foregroundStyle(palette.mutedForeground.color)
    .padding(.vertical, 12)
  }

  private static let explanation =
    "Switching models can affect response quality. Earlier messages may be summarized to fit the new model’s context window."
}

/// Only how long the model thinks, so this says less than a new model does.
struct EffortChangeLine: View {
  let change: EffortChange
  @Environment(\.palette) private var palette

  var body: some View {
    Text("Thinking changed from \(Effort.label(change.from)) to \(Effort.label(change.to))")
      .font(.app(12))
      .foregroundStyle(palette.mutedForeground.color)
      .frame(maxWidth: .infinity)
      .padding(.top, 12)
      .padding(.bottom, 4)
  }
}

// MARK: - What the agent said

/// What the agent said: an answer, a word along the way, or an older task's update.
struct SaidRow: View {
  let message: SaidMessage
  let at: String
  /// Its turn is over, so a reply that was cut short will not grow any more.
  var ended = false
  /// What it changed is still being published, so the answer does not look like the end yet.
  var unfinished = false
  @Environment(ChatModel.self) private var chat: ChatModel?
  @State private var hovering = false

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let completion = message.completion, let plan = completion.plan {
        // The plan says all there is to say.
        PlanLine(plan: plan, seq: completion.seq)
      } else if let completion = message.completion {
        CitedAnswer(text: message.text, seq: completion.seq, citations: completion.citations)
        if !completion.pluginActions.isEmpty || completion.skillDraft != nil {
          OlderProposals(actions: completion.pluginActions, skill: completion.skillDraft)
        }
      } else if message.conversation {
        MarkdownView(text: message.text).equatable()
      } else if !message.text.isEmpty {
        AgentUpdate(text: message.text, submission: message.submission)
      }
      if !unfinished,
        message.completion != nil || (ended && message.conversation && message.note == nil)
      {
        ReplyFooter(
          at: message.completion?.at ?? at,
          text: message.completion?.plan?.markdown ?? message.text,
          seq: chat?.task?.isConversation == true ? message.completion?.seq : nil,
          hovering: hovering)
      }
    }
    .padding(.vertical, 8)
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
  }
}

/// An answer in which the names of the files it rests on open them.
struct CitedAnswer: View {
  let text: String
  let seq: Int
  let citations: [FileCitation]
  @Environment(AppModel.self) private var model

  var body: some View {
    let files = Citations.files(citations)
    if files.isEmpty {
      MarkdownView(text: text).equatable()
    } else {
      MarkdownView(text: Citations.prose(text, files), links: TextLinks(sources: files))
        .equatable()
        .environment(
          \.openURL,
          OpenURLAction { url in
            guard url.scheme == Citations.scheme,
              let index = Int(url.absoluteString.dropFirst(Citations.scheme.count + 1)),
              citations.indices.contains(index)
            else { return model.follow(url) }
            model.openSource(SourcePlace(seq: seq, index: index, citation: citations[index]))
            return .handled
          })
    }
  }
}

/// The files an answer rests on, listed with its work.
struct AnswerSources: View {
  let seq: Int
  let citations: [FileCitation]
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let files = Citations.files(citations)
    if !files.isEmpty {
      ActivityLine(label: Format.count(files.count, "source"), boxed: true) {
        StepsBox(items: files) { file in
          Button {
            model.openSource(
              SourcePlace(seq: seq, index: file.index, citation: citations[file.index]))
          } label: {
            Text(file.label)
              .font(.app(14))
              .foregroundStyle(palette.mutedForeground.color)
              .multilineTextAlignment(.leading)
              .padding(.horizontal, 12)
              .padding(.vertical, 8)
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
    }
  }
}

/// What answers from before 2026-12-26 proposed. Since then the text is a part of the answer.
private struct OlderProposals: View {
  let actions: [String]
  let skill: String?
  @Environment(ChatModel.self) private var chat: ChatModel?
  @State private var texts: [String] = []

  var body: some View {
    Group {
      if texts.isEmpty {
        Color.clear.frame(height: 0)
      } else {
        MarkdownView(text: texts.joined(separator: "\n\n")).equatable().padding(.top, 6)
      }
    }
    .task {
      guard texts.isEmpty, let chat, let client = chat.client else { return }
      var found: [String] = []
      if !actions.isEmpty, let all = try? await client.pluginActions(chat.id) {
        found += actions.compactMap { id in all.first { $0.id == id }.map(Proposals.text) }
      }
      if let skill, let drafts = try? await client.skillDrafts(chat.id) {
        found += drafts.filter { $0.id == skill }.map(Proposals.text)
      }
      texts = found.filter { !$0.isEmpty }
    }
  }
}
