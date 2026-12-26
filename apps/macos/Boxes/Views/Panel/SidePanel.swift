import SwiftUI

extension PanelTool {
  /// What the web app calls each in a new tab and on its tab. A request is a merge request on
  /// GitLab and a pull request elsewhere.
  func label(gitlab: Bool) -> String {
    switch self {
    case .changes: "Changes"
    case .plan: "Plan"
    case .requests: gitlab ? "Merge requests" : "Pull requests"
    case .sideChat: "Side chat"
    case .agents: "Sub-agents"
    case .document: "Document"
    case .skill: "Skill"
    }
  }

  func hint(gitlab: Bool) -> String {
    switch self {
    case .changes: "Review the chat's code changes"
    case .plan: "Read what the agent plans to do"
    case .requests: "Browse the repository's " + (gitlab ? "merge requests" : "pull requests")
    case .sideChat: "Ask a question without interrupting the task"
    case .agents: "Read what the chat's sub-agents did"
    case .document: "Read what the agent wrote"
    case .skill: "Read what a skill says"
    }
  }

  var icon: String {
    switch self {
    case .changes: "plus.forwardslash.minus"
    case .plan: "checklist"
    case .requests: "git.pull.request"
    case .sideChat: "bubble.left"
    case .agents: "square.on.square.dashed"
    case .document: "doc.text"
    case .skill: "scroll"
    }
  }
}

/// The panel beside a chat. Each thing it shows is a tab along the top, beside the controls
/// that open a new tab, fill the page with the panel or put it away.
struct SidePanel: View {
  let chat: ChatModel
  /// The panel has the whole page, so its header must clear what sits in the window's corner.
  var covering = false
  /// Put away, the panel keeps its place and drops everything in it, so nothing loads,
  /// refreshes or is drawn out of sight.
  var active = true
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    if active {
      VStack(spacing: 0) {
        header
        content.frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      .background(palette.background.color, ignoresSafeAreaEdges: [])
      .onChange(of: panelKey, initial: true) { chat.panelShown() }
      .task(id: chat.offers(.sideChat)) {
        if chat.offers(.sideChat) { await chat.side.loadList() }
      }
    }
  }

  private var panelKey: String { chat.panel.source == nil ? chat.activeTab.id : "source" }

  /// What the open tab shows.
  @ViewBuilder
  private var content: some View {
    let source = chat.panel.source
    let tab = chat.isSetup ? nil : chat.activeTab
    ZStack {
      // A document stays as it was left while a source, often one of its own, is read over it.
      if source == nil || tab?.tool == .document {
        self.tab(tab)
          .opacity(source == nil ? 1 : 0)
          .disabled(source != nil)
          .accessibilityHidden(source != nil)
      }
      if let source { SourcePanel(chat: chat, place: source).id(source) }
    }
  }

  @ViewBuilder
  private func tab(_ tab: PanelTab?) -> some View {
    if let tab {
      Group {
        switch tab.tool {
        case .changes: ChangesView(chat: chat)
        case .plan: PlanPanel(chat: chat)
        case .requests: RequestsPanel(chat: chat)
        case .sideChat: SideChatPanel(chat: chat, id: tab.id)
        case .agents: AgentsPanel(chat: chat)
        case .document: DocumentPanel(chat: chat, id: tab.id)
        case .skill: SkillPanel(chat: chat, name: tab.skillName)
        case nil: NewTabView(chat: chat, tab: tab)
        }
      }
      .id(tab.id)
    } else {
      SetupPanel(chat: chat)
    }
  }

  // MARK: Header

  private struct Shown: Identifiable {
    var id: String
    var label: String
    var icon: String
    var state = ChatState.none
  }

  private var shown: [Shown] {
    var tabs: [Shown]
    if chat.isSetup {
      tabs = [Shown(id: "project", label: "Project", icon: "folder")]
    } else {
      // A source opened on its own is the only tab.
      tabs = chat.tabs.filter { !(chat.panel.source != nil && $0.id == PanelTab.blank.id) }
        .map(described)
    }
    if let source = chat.panel.source {
      tabs.append(Shown(id: "source", label: source.citation.source, icon: "doc.text"))
    }
    return tabs
  }

  private func described(_ tab: PanelTab) -> Shown {
    guard let tool = tab.tool else { return Shown(id: tab.id, label: "New tab", icon: "plus") }
    switch tool {
    case .document:
      let document = chat.documents.first { $0.id == tab.id }?.ref
      return Shown(
        id: tab.id, label: document?.title ?? "Document", icon: document?.icon ?? tool.icon)
    case .skill:
      return Shown(id: tab.id, label: tab.skillName, icon: tool.icon)
    case .sideChat:
      return Shown(
        id: tab.id, label: chat.side.title(tab.id) ?? "New side chat", icon: tool.icon,
        state: chat.side.state(tab.id))
    default:
      return Shown(id: tab.id, label: tool.label(gitlab: chat.isGitLab), icon: tool.icon)
    }
  }

  private var selected: String {
    chat.panel.source != nil ? "source" : chat.isSetup ? "project" : chat.activeTab.id
  }

  /// As tall as the bar over the chat, so their lines meet.
  private var header: some View {
    let tabs = shown
    let selected = selected
    return HStack(spacing: 4) {
      ScrollViewReader { proxy in
        ScrollView(.horizontal) {
          HStack(spacing: 4) {
            ForEach(tabs) { tab in
              TabHandle(
                label: tab.label, icon: tab.icon, state: tab.state, selected: tab.id == selected,
                select: { select(tab.id) }, close: { close(tab.id) }
              )
              .id(tab.id)
            }
          }
        }
        .scrollIndicators(.never)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: CGFloat(tabs.count) * (TabHandle.width + 4) - 4, alignment: .leading)
        .onChange(of: selected) { proxy.scrollTo(selected) }
      }
      if !chat.isSetup && !(chat.panel.source == nil && chat.activeTab.tool == nil) {
        let waiting = chat.side.leadState(besides: chat.tabs.map(\.id))
        Button {
          chat.panel.add()
        } label: {
          Image(systemName: "plus").font(.system(size: 12, weight: .medium))
        }
        .buttonStyle(.icon(size: 28))
        .overlay(alignment: .topTrailing) {
          if waiting != .none { ChatStateGlyph(state: waiting).scaleEffect(0.8) }
        }
        .help("New tab")
        .accessibilityLabel("New tab" + (waiting.label.map { ", side chat: " + $0 } ?? ""))
      }
      Spacer(minLength: 8)
    }
    .padding(
      .leading, covering && model.sidebarCollapsed ? Layout.brandWidth(model.titleInset) + 8 : 8
    )
    // The buttons that fill the page with the panel and put it away are the chat header's own,
    // which stay where they are in the window's corner. This is the room they take.
    .padding(.trailing, 8 + PanelButtons.width(wide: model.wideWindow))
    .frame(height: Layout.headerHeight)
    .frame(maxWidth: .infinity)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .windowHandle()
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }

  private func select(_ id: String) {
    guard id != "source" else { return }
    chat.panel.source = nil
    if !chat.isSetup { chat.panel.select(id) }
  }

  private func close(_ id: String) {
    if id == "source" {
      // A source opened on its own leaves no tab behind.
      if chat.tabs.contains(where: { $0.tool != nil }) || chat.isSetup {
        chat.panel.source = nil
      } else {
        model.setPanel(.closed)
      }
    } else if id == "project" || !chat.panel.close(id) {
      model.setPanel(.closed)
    }
  }
}

private struct TabHandle: View {
  static let width: CGFloat = 176

  let label: String
  let icon: String
  let state: ChatState
  let selected: Bool
  let select: () -> Void
  let close: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    HStack(spacing: 0) {
      Button(action: select) {
        HStack(spacing: 8) {
          Image(symbol: icon).font(.system(size: 11, weight: .medium)).frame(width: 14)
          Text(label).font(.app(13, selected ? .medium : .regular)).lineLimit(1)
          Spacer(minLength: 0)
          if state != .none { ChatStateGlyph(state: state) }
        }
        .foregroundStyle(
          (selected || hovering ? palette.foreground : palette.mutedForeground).color
        )
        .padding(.leading, 10)
        .padding(.trailing, 6)
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .help(label)
      .accessibilityAddTraits(selected ? .isSelected : [])
      Button(action: close) {
        Image(systemName: "xmark").font(.system(size: 9, weight: .medium))
      }
      .buttonStyle(.icon(size: 24))
      .foregroundStyle(palette.mutedForeground.color)
      .help("Close tab")
      .accessibilityLabel("Close " + (label == "New tab" ? "new tab" : label + " tab"))
    }
    .padding(.trailing, 4)
    .frame(width: Self.width, height: 32)
    .background(
      selected ? palette.muted.color : hovering ? palette.muted.color.opacity(0.6) : .clear,
      ignoresSafeAreaEdges: []
    )
    .onHover { hovering = $0 }
    .onMiddleClick(close)
  }
}

/// A new tab lists what it can become: a tool, a document, or a side chat started before.
private struct NewTabView: View {
  let chat: ChatModel
  let tab: PanelTab
  @Environment(\.palette) private var palette

  var body: some View {
    GeometryReader { geometry in
      ScrollView {
        VStack(alignment: .leading, spacing: 24) {
          list("Tools") {
            ForEach([PanelTool.changes, .plan, .requests, .sideChat, .agents], id: \.self) { tool in
              if chat.offers(tool) {
                NewTabRow(
                  label: tool.label(gitlab: chat.isGitLab), icon: tool.icon,
                  hint: tool.hint(gitlab: chat.isGitLab)
                ) { chat.panel.show(PanelTab(tool), replacing: tab.id) }
              }
            }
          }
          if !chat.documents.isEmpty {
            list("Documents") {
              ForEach(chat.documents) { document in
                NewTabRow(
                  label: document.ref.title, icon: document.ref.icon,
                  hint: "\(document.ref.title) (\(document.ref.name))"
                ) { chat.panel.show(PanelTab(.document, document.id), replacing: tab.id) }
              }
            }
          }
          if chat.offers(.sideChat), !chat.side.chats.isEmpty {
            list("Side chats") {
              ForEach(chat.side.chats) { side in
                NewTabRow(
                  label: side.title, icon: PanelTool.sideChat.icon, hint: side.title,
                  state: chat.side.state(side.id)
                ) { chat.panel.show(PanelTab(.sideChat, side.id), replacing: tab.id) }
              }
            }
          }
        }
        .frame(maxWidth: 288)
        .padding(24)
        .frame(maxWidth: .infinity, minHeight: geometry.size.height)
      }
    }
  }

  private func list(_ title: String, @ViewBuilder rows: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title)
        .font(.app(13, .medium))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
      rows()
    }
  }
}

private struct NewTabRow: View {
  let label: String
  let icon: String
  let hint: String
  var state = ChatState.none
  let action: () -> Void
  @Environment(\.palette) private var palette

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        Image(symbol: icon).font(.system(size: 13)).frame(width: 16)
        Text(label).font(.app(14)).lineLimit(1)
        Spacer(minLength: 0)
        if state != .none { ChatStateGlyph(state: state) }
      }
      .foregroundStyle(palette.foreground.color)
      .padding(.horizontal, 12)
      .frame(height: 40)
      .rowHighlight()
    }
    .buttonStyle(.plain)
    .help(hint)
  }
}

private let splitSpace = "split"

/// The chat page with its panel to the right. Opening the panel takes its width from the
/// page, and filling the page grows it from there. The edge between them drags to share the
/// room differently, and the choice is kept. Where there is no room for both, the panel covers
/// the page.
/// The buttons in the window's corner while the panel is open. The one that puts it away is the
/// one that opened it, in the same place.
enum PanelButtons {
  static func width(wide: Bool) -> CGFloat { wide ? 28 + 4 + 28 : 28 }
}

struct ChatSplit<Page: View, Under: View, Over: View>: View {
  let chat: ChatModel
  /// The page, given the width it has beside the panel.
  @ViewBuilder var page: (CGFloat) -> Page
  /// What is held to the corner of the room the page and panel share. The panel covers it.
  @ViewBuilder var under: (CGSize) -> Under
  /// What stays in that corner over the panel too.
  @ViewBuilder var over: () -> Over
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var mounted = false
  @State private var dragging = false
  @State private var hoveringEdge = false

  var body: some View {
    GeometryReader { geometry in
      // Where the page is heading, not where it is: the room is part-way there while the
      // sidebar slides.
      let area = model.pageWidth
      let docked = model.wideWindow
      let open = chat.panel.state != .closed
      let full = chat.panel.state == .full
      let width = model.panelWidth(in: area).rounded()
      // The panel covers the page: nothing behind it can be reached.
      let covering = full || (open && !docked)
      ZStack(alignment: .topTrailing) {
        HStack(spacing: 0) {
          page(area - (docked && open ? width : 0))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
          // The room the panel takes from the page. It keeps it while the panel fills the
          // page, so nothing behind it reflows.
          if docked { Color.clear.wholeWidth(open ? width : 0) }
        }
        .allowsHitTesting(!covering)
        under(geometry.size).allowsHitTesting(!open)
        // The panel's place is always there, pushed off the right edge while it is closed, so
        // it slides in at the pace the page gives way. Only its contents come and go.
        let place = covering || !docked ? area : width
        Color.clear
          .frame(width: place)
          .frame(maxHeight: .infinity)
          // Always there: a view that arrives with the slide would not move with it.
          .overlay { SidePanel(chat: chat, covering: covering, active: mounted || open) }
          .accessibilityHidden(!open)
          .overlay(alignment: .leading) {
            // The line is always there so that it travels with the panel.
            Rectangle()
              .fill(palette.input.color)
              .frame(width: 1)
              .opacity(docked && !full ? 1 : 0)
          }
          // By itself: together with the line, each would be centred on the other.
          .overlay(alignment: .leading) {
            if docked && open && !full { edge(area: area) }
          }
          .wholeOffset(x: open ? 0 : place)
          .reachable(open)
        over()
      }
      .clipped()
      .coordinateSpace(.named(splitSpace))
      .onChange(of: open, initial: true) { _, open in
        if open {
          mounted = true
        } else {
          // It stays until it has slid out.
          Task {
            try? await Task.sleep(nanoseconds: 320_000_000)
            if chat.panel.state == .closed { mounted = false }
          }
        }
      }
    }
  }

  /// The edge between the page and the panel. Drag it to resize; double-click to reset.
  private func edge(area: CGFloat) -> some View {
    Rectangle()
      .fill(palette.tint(dragging ? 0.4 : hoveringEdge ? 0.25 : 0))
      .frame(width: 6)
      .offset(x: -2.5)
      .contentShape(Rectangle().inset(by: -2))
      .onHover { inside in
        hoveringEdge = inside
        if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
      }
      .gesture(
        DragGesture(minimumDistance: 1, coordinateSpace: .named(splitSpace))
          .onChanged { gesture in
            dragging = true
            model.resizePanel(to: area - gesture.location.x, in: area)
          }
          .onEnded { _ in dragging = false }
      )
      .simultaneousGesture(TapGesture(count: 2).onEnded { model.resizePanel(to: nil, in: area) })
      .help("Drag to resize")
      .accessibilityLabel("Resize panel")
  }
}
