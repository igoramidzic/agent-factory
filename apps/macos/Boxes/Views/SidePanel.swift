import SwiftUI

/// What the panel beside a chat can show. Each opens as a tab.
enum PanelTool: String, CaseIterable, Identifiable {
  case changes

  var id: String { rawValue }

  var label: String {
    switch self {
    case .changes: "Changes"
    }
  }

  var hint: String {
    switch self {
    case .changes: "Review the chat's code changes"
    }
  }

  var icon: String {
    switch self {
    case .changes: "plus.forwardslash.minus"
    }
  }
}

/// The panel beside a chat. It opens on what it can show. Whatever is picked becomes a tab
/// along the top, beside the controls that fill the page with the panel or put it away.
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
        Group {
          switch chat.panelTab {
          case .changes: ChangesView(chat: chat)
          case nil: tools
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      .background(palette.background.color, ignoresSafeAreaEdges: [])
    }
  }

  // MARK: Header

  /// As tall as the bar over the chat, so their lines meet.
  private var header: some View {
    HStack(spacing: 4) {
      if let tool = chat.panelTab {
        tab(tool.label, icon: tool.icon, closeHelp: "Close \(tool.label) tab") {
          chat.panelTab = nil
        }
        MenuButton(
          id: "panel-tools", width: 256,
          entries: {
            PanelTool.allCases.map { tool in
              .item(tool.label, icon: tool.icon, hint: tool.hint) { chat.panelTab = tool }
            }
          }
        ) { _ in
          Image(systemName: "plus").font(.system(size: 12, weight: .medium))
        }
        .buttonStyle(.icon(size: 28))
        .help("New tab")
        .accessibilityLabel("New tab")
      } else {
        // With nothing picked, the panel is a new tab of its own: closing it puts the panel away.
        tab("New tab", icon: "plus", closeHelp: "Close new tab") { model.setPanel(.closed) }
      }
      Spacer(minLength: 8)
    }
    .padding(.leading, covering && model.sidebarCollapsed ? Layout.brandWidth(model.titleInset) + 8 : 8)
    // The buttons that fill the page with the panel and put it away are the chat header's own,
    // which stay where they are in the window's corner. This is the room they take.
    .padding(.trailing, 8 + PanelButtons.width(wide: model.wideWindow))
    .frame(height: Layout.headerHeight)
    .frame(maxWidth: .infinity)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .windowHandle()
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }

  private func tab(
    _ label: String, icon: String, closeHelp: String, close: @escaping () -> Void
  ) -> some View {
    HStack(spacing: 0) {
      HStack(spacing: 8) {
        Image(systemName: icon).font(.system(size: 11, weight: .medium))
        Text(label).font(.app(13, .medium)).lineLimit(1)
      }
      .foregroundStyle(palette.foreground.color)
      .padding(.leading, 10)
      .padding(.trailing, 8)
      Button(action: close) {
        Image(systemName: "xmark").font(.system(size: 9, weight: .medium))
      }
      .buttonStyle(.icon(size: 24))
      .foregroundStyle(palette.mutedForeground.color)
      .help("Close tab")
      .accessibilityLabel(closeHelp)
    }
    .padding(.trailing, 4)
    .frame(height: 32)
    .background(palette.muted.color, ignoresSafeAreaEdges: [])
  }

  // MARK: New tab

  private var tools: some View {
    GeometryReader { geometry in
      let columns = Array(
        repeating: GridItem(.flexible(), spacing: 8), count: geometry.size.width >= 480 ? 2 : 1)
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          Text("Tools").font(.app(15, .medium)).foregroundStyle(palette.foreground.color)
          LazyVGrid(columns: columns, spacing: 8) {
            ForEach(PanelTool.allCases) { tool in
              ToolCard(tool: tool) { chat.panelTab = tool }
            }
          }
        }
        .frame(maxWidth: 576)
        .padding(24)
        .frame(maxWidth: .infinity, minHeight: geometry.size.height)
      }
    }
  }
}

private struct ToolCard: View {
  let tool: PanelTool
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(systemName: tool.icon)
          .font(.system(size: 13))
          .frame(width: 16)
          .foregroundStyle(palette.mutedForeground.color)
        Text(tool.label).font(.app(13)).foregroundStyle(palette.foreground.color)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 12)
      .frame(height: 44)
      .background((hovering ? palette.muted : palette.card).color, ignoresSafeAreaEdges: [])
      .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help(tool.hint)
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
      let open = chat.panel != .closed
      let full = chat.panel == .full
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
            if chat.panel == .closed { mounted = false }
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
      .offset(x: -1)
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
