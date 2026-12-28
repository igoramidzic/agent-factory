import SwiftUI

/// The pull or merge requests of a chat's repository: a tab per state with its count, then a
/// row per request. It opens on the chat's own, with the repository's one click away. A row
/// opens the request here. Follows the web app's `requests-panel.tsx`.
struct RequestsPanel: View {
  let chat: ChatModel

  var body: some View {
    let list = chat.panel.requests
    if let link = chat.panel.request {
      RequestDetailView(
        chat: chat, number: link.number, url: link.url,
        summary: list.opened?.number == link.number ? list.opened : nil
      ) { chat.panel.request = nil }
      .id(link.number)
    } else if let opened = list.opened {
      RequestDetailView(chat: chat, number: opened.number, url: opened.url, summary: opened) {
        list.opened = nil
      }
      .id(opened.number)
    } else {
      RequestListView(chat: chat, list: list)
    }
  }
}

private struct RequestListView: View {
  let chat: ChatModel
  let list: RequestList
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// The list on screen. The tabs show at once where someone goes, while this one fades out.
  @State private var shown: RequestList.Key?
  @State private var faded = false

  private var words: RequestWords { RequestWords(chat.task?.requestsProvider) }

  var body: some View {
    let key = shown ?? list.key
    let counted = list.counted(list.key)
    VStack(spacing: 0) {
      scopes
      states(counted)
      TimelineView(.periodic(from: .now, by: 30)) { context in
        rows(key, now: context.date)
      }
      .opacity(faded ? 0 : 1)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
    .task(id: list.key) { await turn(to: list.key) }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification))
    {
      _ in Task { await list.load(list.key, in: chat) }
    }
  }

  private func turn(to key: RequestList.Key) async {
    guard shown != nil, shown != key else {
      shown = key
      await list.load(key, in: chat)
      return
    }
    if !reduceMotion {
      withAnimation(.easeOut(duration: 0.15)) { faded = true }
      try? await Task.sleep(nanoseconds: 150_000_000)
      if Task.isCancelled { return }
    }
    shown = key
    await list.load(key, in: chat)
    if Task.isCancelled { return }
    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { faded = false }
  }

  private var scopes: some View {
    HStack(spacing: 4) {
      ForEach(RequestScope.allCases, id: \.self) { scope in
        ScopeButton(label: scope.label, pressed: list.scope == scope) { list.scope = scope }
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Whose " + words.some)
  }

  private func states(_ counted: RepositoryRequests?) -> some View {
    let loading = list.loading.contains(list.key)
    return HStack(spacing: 8) {
      ScrollView(.horizontal) {
        HStack(spacing: 16) {
          ForEach(RequestState.allCases, id: \.self) { state in
            StateTab(
              label: state.label, count: counted.map { state.count($0.counts) },
              selected: list.key.state == state
            ) { list.states[list.scope] = state }
          }
        }
      }
      .scrollIndicators(.never)
      .accessibilityElement(children: .contain)
      .accessibilityLabel(words.many + " by state")
      HStack(spacing: 4) {
        Button {
          Task { await list.refresh(in: chat) }
        } label: {
          Group {
            if loading {
              Spinner(size: 12)
            } else {
              Image(systemName: "arrow.clockwise").font(.system(size: 12, weight: .medium))
            }
          }
          .foregroundStyle(palette.mutedForeground.color)
        }
        .buttonStyle(.icon(size: 28))
        .disabled(loading)
        .help("Refresh")
        .accessibilityLabel("Refresh " + words.some)
        if let url = counted?.url.webURL {
          HostButton(help: "Open in " + words.host, url: url)
            .accessibilityLabel("Open \(words.some) in \(words.host)")
        }
      }
    }
    .padding(.leading, 12)
    .padding(.trailing, 8)
    .frame(height: 40)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }

  @ViewBuilder
  private func rows(_ key: RequestList.Key, now: Date) -> some View {
    if let pages = list.pages[key] {
      if pages.items.isEmpty {
        VStack(spacing: 8) {
          Image(symbol: "git.pull.request").font(.system(size: 18))
          Text(Requests.none(words, state: key.state, scope: key.scope))
            .font(.app(14))
            .multilineTextAlignment(.center)
          if key.scope == .chat {
            Button("Show the repository’s") { list.scope = .repository }
              .buttonStyle(.app(.outline, height: 28, padding: 10, fontSize: 13))
          }
        }
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.horizontal, 24)
        .padding(.vertical, 48)
        .frame(maxWidth: .infinity)
      } else {
        GeometryReader { geometry in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
              ForEach(pages.items) { item in
                RequestRow(
                  item: item, words: words, now: now, listed: key.state,
                  current: key.scope == .repository && item.sourceBranch == pages.first.chatBranch,
                  wide: geometry.size.width >= 448
                ) { list.opened = item }
              }
              if let error = list.moreErrors[key] {
                Text(error)
                  .font(.app(14))
                  .foregroundStyle(palette.negative.color)
                  .padding(.horizontal, 12)
                  .padding(.vertical, 8)
              } else if pages.next != nil {
                Color.clear.frame(height: 1)
              }
            }
          }
          // The next page is asked for well before the end comes into view, so the list just
          // goes on. A page too short to scroll fills itself up.
          .onScrollGeometryChange(for: Bool.self) { scroll in
            scroll.contentOffset.y + scroll.containerSize.height > scroll.contentSize.height - 800
          } action: { _, near in
            if near { Task { await list.more(key, in: chat) } }
          }
          .onChange(of: pages.items.count, initial: true) { _, count in
            if CGFloat(count) * 60 < geometry.size.height + 800 {
              Task { await list.more(key, in: chat) }
            }
          }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(
          "\(key.state.label) \(words.some)" + (key.scope == .chat ? " of this chat" : ""))
      }
    } else if let error = list.errors[key] {
      PanelProblem(message: error) { Task { await list.load(key, in: chat, again: true) } }
        .padding(12)
    }
  }
}

/// Opens a page on the code host.
struct HostButton: View {
  let help: String
  let url: URL
  @Environment(\.palette) private var palette

  var body: some View {
    Button {
      NSWorkspace.shared.open(url)
    } label: {
      Image(systemName: "arrow.up.forward.square")
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(palette.mutedForeground.color)
    }
    .buttonStyle(.icon(size: 28))
    .help(help)
    .accessibilityAddTraits(.isLink)
  }
}

private struct ScopeButton: View {
  let label: String
  let pressed: Bool
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      Text(label)
        .font(.app(12))
        .foregroundStyle(
          (pressed
            ? palette.background : hovering ? palette.foreground : palette.mutedForeground).color
        )
        .padding(.horizontal, 10)
        .frame(height: 28)
        .background(pressed ? palette.foreground.color : .clear, ignoresSafeAreaEdges: [])
        .overlay {
          Rectangle().strokeBorder(
            (pressed ? palette.foreground : palette.input).color, lineWidth: 1)
        }
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .accessibilityAddTraits(pressed ? .isSelected : [])
  }
}

private struct StateTab: View {
  let label: String
  let count: Int?
  let selected: Bool
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 6) {
        Text(label).font(.app(14, selected ? .medium : .regular))
        if let count {
          Text("\(count)")
            .font(.app(12))
            .monospacedDigit()
            .foregroundStyle(palette.mutedForeground.color)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(palette.muted.color, ignoresSafeAreaEdges: [])
        }
      }
      .foregroundStyle((selected || hovering ? palette.foreground : palette.mutedForeground).color)
      .fixedSize()
      .frame(height: 40)
      .overlay(alignment: .bottom) {
        if selected { Rectangle().fill(palette.foreground.color).frame(height: 2) }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

// MARK: - Parts

/// Never told by colour alone: each state of a pipeline has its own icon and word.
struct RequestCheck {
  var label: String
  var icon: String
  var tone: KeyPath<Palette, RGB>

  init?(_ status: String?) {
    switch status {
    case "passed": self.init("passed", "checkmark.circle", \.positive)
    case "failed": self.init("failed", "xmark.circle", \.negative)
    case "running": self.init("running", "smallcircle.filled.circle", \.info)
    case "pending": self.init("pending", "pause.circle", \.warning)
    case "canceled": self.init("canceled", "circle.slash", \.mutedForeground)
    case "skipped": self.init("skipped", "chevron.right.2", \.mutedForeground)
    case "manual": self.init("waiting for a manual action", "gearshape", \.mutedForeground)
    default: return nil
    }
  }

  private init(_ label: String, _ icon: String, _ tone: KeyPath<Palette, RGB>) {
    self.label = label
    self.icon = icon
    self.tone = tone
  }
}

struct RequestLabelTag: View {
  let label: RepositoryRequest.Label
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 4) {
      if let color = label.color.flatMap(Self.color) {
        Rectangle().fill(color).frame(width: 8, height: 8)
      }
      Text(label.name).lineLimit(1)
    }
    .font(.app(12))
    .padding(.horizontal, 6)
    .padding(.vertical, 2)
    .frame(maxWidth: 160)
    .fixedSize()
    .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
  }

  /// "#0e8a16".
  private static func color(_ hex: String) -> Color? {
    let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
    return RGB(hex: value).color
  }
}

private struct RequestRow: View {
  let item: RepositoryRequest
  let words: RequestWords
  let now: Date
  let listed: RequestState
  /// It came from this chat's branch.
  let current: Bool
  let wide: Bool
  let open: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let layout =
      wide
      ? AnyLayout(HStackLayout(alignment: .top, spacing: 16))
      : AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
    layout {
      VStack(alignment: .leading, spacing: 4) {
        Button(action: open) {
          (Text(Requests.saysDraft(item) ? "Draft: " : "")
            .foregroundStyle(palette.mutedForeground.color) + Text(item.title).underline(hovering))
            .font(.app(14, .medium))
            .foregroundStyle(palette.foreground.color)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        WrappingRow(lineSpacing: 4) {
          Text(
            "\(words.sign)\(item.number) · created \(Format.ago(item.createdAt, now: now))"
              + (item.author.map { " by " + $0 } ?? ""))
          HStack(spacing: 4) {
            Image(systemName: "arrow.triangle.branch").font(.system(size: 10))
            Text(item.targetBranch).lineLimit(1).truncationMode(.tail)
          }
          .font(.mono(11))
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .frame(maxWidth: 160)
          .fixedSize()
          .background(palette.muted.color, ignoresSafeAreaEdges: [])
          .help("\(item.sourceBranch) into \(item.targetBranch)")
          .accessibilityLabel("Target branch \(item.targetBranch)")
          if current {
            Text("This chat")
              .foregroundStyle(palette.foreground.color)
              .padding(.horizontal, 6)
              .padding(.vertical, 2)
              .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
          }
          ForEach(item.labels, id: \.name) { RequestLabelTag(label: $0) }
        }
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      side
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
    .accessibilityElement(children: .contain)
  }

  private var side: some View {
    let layout =
      wide
      ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 4))
      : AnyLayout(HStackLayout(spacing: 12))
    return layout {
      HStack(spacing: 12) { marks }
      if !wide { Spacer(minLength: 0) }
      Text("updated " + Format.ago(item.updatedAt, now: now)).lineLimit(1).fixedSize()
    }
    .font(.app(12))
    .foregroundStyle(palette.mutedForeground.color)
  }

  @ViewBuilder
  private var marks: some View {
    if listed != .open, item.state != "open" {
      Text(item.state == "merged" ? "MERGED" : "CLOSED")
        .font(.app(12, .medium))
        .foregroundStyle(palette.foreground.color)
        .accessibilityLabel(item.state == "merged" ? "Merged" : "Closed")
    }
    if let checks = RequestCheck(item.checks) {
      Image(symbol: checks.icon)
        .font(.system(size: 13))
        .foregroundStyle(palette[keyPath: checks.tone].color)
        .help("\(words.runs): \(checks.label)")
        .accessibilityLabel("\(words.runs) \(checks.label)")
    }
    if item.approved {
      HStack(spacing: 4) {
        Image(systemName: "checkmark").font(.system(size: 10, weight: .medium))
        Text("Approved")
      }
      .foregroundStyle(palette.positive.color)
    }
    if item.comments > 0 {
      HStack(spacing: 4) {
        Image(systemName: "bubble.left").font(.system(size: 11))
        Text("\(item.comments)").monospacedDigit()
      }
      .help(Format.count(item.comments, "comment"))
      .accessibilityElement()
      .accessibilityLabel("Comments \(item.comments)")
    }
  }
}
