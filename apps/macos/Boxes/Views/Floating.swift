import AppKit
import SwiftUI

/// Where a floating surface sits against what it is anchored to.
enum FloatingPlacement: Equatable {
  enum Side: Equatable {
    case leading
    case center
    case trailing
  }

  /// Under the anchor. Goes above it instead where there is no room below.
  case below(Side)
  /// Over the anchor. Goes below it instead where there is no room above.
  case above(Side)
  /// To the right of the anchor, level with its top: a submenu.
  case beside
  /// With its corner at the anchor's origin: a menu opened at the pointer.
  case pointer
}

/// The one popover or menu that can be open in the window. It is drawn by `FloatingLayer`, above
/// the page, so nothing it is anchored inside can clip it.
@MainActor
@Observable
final class Floating {
  struct Surface: Identifiable {
    let id: String
    var anchor: CGRect
    var placement: FloatingPlacement
    var menu: MenuModel?
    var content: () -> AnyView
    var onDismiss: () -> Void = {}
  }

  /// The coordinate space anchors are measured in: the window's content.
  nonisolated static let space = "window"

  private(set) var surface: Surface? {
    didSet {
      if surface?.id != oldValue?.id { frames = [:] }
    }
  }

  init() { watchClicks() }

  /// Where the open panel and its submenu are drawn, in the window's content.
  @ObservationIgnored var frames: [Int: CGRect] = [:]
  @ObservationIgnored private var clicks: Any?

  /// What the press now under way closed, until the button comes up again.
  @ObservationIgnored private var pressClosed: String?

  /// Whether the press that is ending on a surface's own button is the one that just closed
  /// it. The button then leaves it closed and does not open it again.
  func closedByThisPress(_ id: String) -> Bool {
    guard pressClosed == id else { return false }
    pressClosed = nil
    return true
  }

  /// A press anywhere outside what is open closes it, and still lands on what is under the
  /// pointer: one click closes a menu and opens the next, or picks something on the page.
  /// Watching the window's presses, not a view laid under the panel, also covers the text
  /// views and other AppKit views on the page.
  private func watchClicks() {
    clicks = NSEvent.addLocalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseUp]
    ) { [weak self] event in
      MainActor.assumeIsolated {
        guard let self else { return }
        if event.type == .leftMouseUp {
          // After the button under the pointer has had its say.
          DispatchQueue.main.async { self.pressClosed = nil }
          return
        }
        self.pressClosed = nil
        guard let open = self.surface, let window = event.window,
          window.styleMask.contains(.fullSizeContentView), let content = window.contentView
        else { return }
        let point = CGPoint(
          x: event.locationInWindow.x, y: content.bounds.height - event.locationInWindow.y)
        if self.frames.values.contains(where: { $0.contains(point) }) { return }
        self.pressClosed = open.id
        self.dismiss()
      }
      return event
    }
  }

  var isOpen: Bool { surface != nil }

  func isShowing(_ id: String) -> Bool { surface?.id == id }

  func show(_ next: Surface) {
    let old = surface
    surface = next
    if let old, old.id != next.id { old.onDismiss() }
  }

  /// Closes whatever is open and tells its owner.
  func dismiss() {
    guard let old = surface else { return }
    surface = nil
    old.onDismiss()
  }

  /// Closes the surface an owner opened itself, without telling it.
  func close(_ id: String) {
    if surface?.id == id { surface = nil }
  }

  func move(_ id: String, to anchor: CGRect) {
    if surface?.id == id, surface?.anchor != anchor { surface?.anchor = anchor }
  }

  /// Opens a menu. `width` fixes how wide it is; without one it is as wide as its rows need.
  func menu(
    _ id: String, anchor: CGRect, placement: FloatingPlacement, width: CGFloat? = nil,
    entries: [MenuEntry], onDismiss: @escaping () -> Void = {}
  ) {
    let menu = MenuModel(entries: entries, width: width)
    show(
      Surface(
        id: id, anchor: anchor, placement: placement, menu: menu,
        content: { AnyView(MenuPanel(menu: menu, level: 0)) }, onDismiss: onDismiss))
  }

  /// Returns whether the key was for the open surface. Escape closes it, and a menu takes
  /// every other plain key, so nothing behind it is typed into.
  func handle(_ event: NSEvent) -> Bool {
    guard let surface else { return false }
    let held = event.modifierFlags.intersection([.command, .control, .option])
    if event.keyCode == 53, held.isEmpty {
      if let menu = surface.menu, menu.sub != nil {
        menu.closeSub()
      } else {
        dismiss()
      }
      return true
    }
    guard let menu = surface.menu else { return false }
    if !held.isEmpty { return false }
    switch event.keyCode {
    case 125: menu.step(1)
    case 126: menu.step(-1)
    case 124: menu.openSub()
    case 123: menu.closeSub()
    case 36, 76, 49:
      if let entry = menu.activate() {
        dismiss()
        entry.action()
      }
    default:
      // A row can name a letter that runs it while its menu is open.
      if let entry = menu.entry(for: event.charactersIgnoringModifiers) {
        dismiss()
        if !event.isARepeat { entry.action() }
      }
    }
    return true
  }
}

// MARK: - Layer

/// Draws the open surface over the page, and closes it on a click anywhere else.
struct FloatingLayer: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    let floating = model.floating
    ZStack {
      if let surface = floating.surface {
        AnchoredLayout(anchor: surface.anchor, placement: surface.placement) {
          surface.content().modifier(FrameReport(floating: floating, level: 0))
        }
        .id(surface.id)
        // It appears where it belongs: only its opacity changes, and briefly.
        .transaction { $0.animation = nil }
        .transition(.opacity.animation(.easeOut(duration: 0.06)))
        if let menu = surface.menu, let sub = menu.sub, let anchor = menu.frames[sub],
          let children = menu.entries[sub].children
        {
          AnchoredLayout(anchor: anchor, placement: .beside) {
            MenuPanel(menu: menu, level: 1, entries: children)
              .modifier(FrameReport(floating: floating, level: 1))
          }
          .id(surface.id + ":" + String(sub))
          .transaction { $0.animation = nil }
          .transition(.opacity.animation(.easeOut(duration: 0.06)))
        }
      }
    }
  }
}

/// Tells the layer's owner where a panel is, so a press on it is not taken for one outside.
private struct FrameReport: ViewModifier {
  let floating: Floating
  let level: Int

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Floating.space)) } action: {
        floating.frames[level] = $0
      }
      .onDisappear { floating.frames[level] = nil }
  }
}

/// Fills the window and places its one child against `anchor`, kept inside the window.
private struct AnchoredLayout: SwiftUI.Layout {
  var anchor: CGRect
  var placement: FloatingPlacement
  var gap: CGFloat = 4
  var margin: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    guard let subview = subviews.first else { return }
    let room = CGSize(
      width: max(0, bounds.width - margin * 2), height: max(0, bounds.height - margin * 2))
    var size = subview.sizeThatFits(.unspecified)
    if size.width > room.width || size.height > room.height {
      size = subview.sizeThatFits(
        ProposedViewSize(width: min(size.width, room.width), height: min(size.height, room.height)))
    }
    var x: CGFloat
    var y: CGFloat
    func across(_ side: FloatingPlacement.Side) -> CGFloat {
      switch side {
      case .leading: anchor.minX
      case .center: anchor.midX - size.width / 2
      case .trailing: anchor.maxX - size.width
      }
    }
    let below = anchor.maxY + gap
    let above = anchor.minY - gap - size.height
    switch placement {
    case .below(let side):
      x = across(side)
      y = below + size.height > bounds.height - margin && above >= margin ? above : below
    case .above(let side):
      x = across(side)
      y = above < margin && below + size.height <= bounds.height - margin ? below : above
    case .beside:
      x = anchor.maxX
      if x + size.width > bounds.width - margin { x = anchor.minX - size.width }
      y = anchor.minY
    case .pointer:
      x = anchor.minX
      if x + size.width > bounds.width - margin { x = anchor.minX - size.width }
      y = anchor.minY
      if y + size.height > bounds.height - margin { y = anchor.minY - size.height }
    }
    x = min(max(x, margin), max(margin, bounds.width - margin - size.width))
    y = min(max(y, margin), max(margin, bounds.height - margin - size.height))
    subview.place(
      at: CGPoint(x: bounds.minX + x.rounded(), y: bounds.minY + y.rounded()),
      proposal: ProposedViewSize(size))
  }
}

// MARK: - Panel look

/// The look every floating surface shares: the popover colour, a thin ring and a soft shadow
/// under the panel alone. The shadow is on the background shape, so nothing inside casts one.
private struct FloatingPanelStyle: ViewModifier {
  var lifted: Bool
  @Environment(\.palette) private var palette

  func body(content: Content) -> some View {
    content
      .background {
        Rectangle()
          .fill(palette.popover.color)
          .shadow(
            color: .black.opacity(palette.isDark ? 0.5 : (lifted ? 0.22 : 0.14)),
            radius: lifted ? 28 : 10, y: lifted ? 12 : 4)
      }
      .overlay { Rectangle().strokeBorder(palette.tint(palette.isDark ? 0.14 : 0.1), lineWidth: 1) }
  }
}

extension View {
  /// `lifted` is for what sits over a dimmed page: the search box and sheets.
  func floatingPanel(lifted: Bool = false) -> some View {
    modifier(FloatingPanelStyle(lifted: lifted))
  }

  /// Shows `panel` as a popover anchored to this view while `isPresented` is true.
  ///
  /// The panel is drawn by the window's floating layer, so it must be a view that reads its
  /// own state: what the closure captures is not watched for changes.
  func floating<Panel: View>(
    isPresented: Binding<Bool>, id: String, placement: FloatingPlacement,
    @ViewBuilder panel: @escaping () -> Panel
  ) -> some View {
    modifier(
      FloatingPresenter(isPresented: isPresented, id: id, placement: placement, panel: panel))
  }
}

private struct FloatingPresenter<Panel: View>: ViewModifier {
  @Binding var isPresented: Bool
  let id: String
  let placement: FloatingPlacement
  let panel: () -> Panel
  @Environment(AppModel.self) private var model
  @State private var frame = CGRect.zero

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Floating.space)) } action: {
        frame = $0
        model.floating.move(id, to: $0)
      }
      .onChange(of: isPresented, initial: true) { _, open in
        if open {
          let panel = panel
          let binding = $isPresented
          model.floating.show(
            Floating.Surface(
              id: id, anchor: frame, placement: placement,
              content: { AnyView(panel().floatingPanel()) },
              onDismiss: { binding.wrappedValue = false }))
        } else {
          model.floating.close(id)
        }
      }
      .onDisappear {
        if isPresented {
          model.floating.close(id)
          isPresented = false
        }
      }
  }
}

// MARK: - Right click

extension View {
  /// Calls `action` with where the pointer is, in the window's content, on a right click or a
  /// Control-click. Other clicks pass through to the view.
  func onRightClick(_ action: @escaping (CGPoint) -> Void) -> some View {
    overlay { RightClickCatcher(action: action) }
  }
}

extension View {
  /// Calls `action` on a click of the middle button, as browsers close a tab.
  func onMiddleClick(_ action: @escaping () -> Void) -> some View {
    overlay { MiddleClickCatcher(action: action) }
  }
}

private struct MiddleClickCatcher: NSViewRepresentable {
  let action: () -> Void

  func makeNSView(context: Context) -> CatcherView { CatcherView() }

  func updateNSView(_ view: CatcherView, context: Context) { view.action = action }

  final class CatcherView: NSView {
    var action: (() -> Void)?

    override func hitTest(_ point: NSPoint) -> NSView? {
      let type = NSApp.currentEvent?.type
      return type == .otherMouseDown || type == .otherMouseUp ? super.hitTest(point) : nil
    }

    override func otherMouseDown(with event: NSEvent) {}

    override func otherMouseUp(with event: NSEvent) {
      if event.buttonNumber == 2 { action?() }
    }
  }
}

private struct RightClickCatcher: NSViewRepresentable {
  let action: (CGPoint) -> Void

  func makeNSView(context: Context) -> CatcherView {
    let view = CatcherView()
    view.action = action
    return view
  }

  func updateNSView(_ view: CatcherView, context: Context) {
    view.action = action
  }

  final class CatcherView: NSView {
    var action: ((CGPoint) -> Void)?

    private static func isSecondary(_ event: NSEvent?) -> Bool {
      guard let event else { return false }
      return event.type == .rightMouseDown
        || (event.type == .leftMouseDown && event.modifierFlags.contains(.control))
    }

    // Only a secondary click lands here. Everything else goes to the view underneath.
    override func hitTest(_ point: NSPoint) -> NSView? {
      Self.isSecondary(NSApp.currentEvent) ? super.hitTest(point) : nil
    }

    override func rightMouseDown(with event: NSEvent) { report(event) }

    override func mouseDown(with event: NSEvent) {
      if Self.isSecondary(event) { report(event) } else { super.mouseDown(with: event) }
    }

    private func report(_ event: NSEvent) {
      guard let content = window?.contentView else { return }
      let point = event.locationInWindow
      action?(CGPoint(x: point.x, y: content.bounds.height - point.y))
    }
  }
}

// MARK: - Text field that takes the keyboard

/// A plain one-line field that takes the keyboard as soon as it is in the window. SwiftUI's
/// own focus does not reliably take it from the message box, which is an AppKit text view.
struct FocusField: NSViewRepresentable {
  @Binding var text: String
  var placeholder: String
  var fontSize: CGFloat = 14
  var palette: Palette
  var onSubmit: (() -> Void)?

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> NSTextField {
    let field = AutoFocusField()
    field.isBordered = false
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.lineBreakMode = .byTruncatingTail
    field.cell?.usesSingleLineMode = true
    field.cell?.isScrollable = true
    field.delegate = context.coordinator
    field.stringValue = text
    field.setContentHuggingPriority(.defaultLow, for: .horizontal)
    field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    style(field)
    return field
  }

  func updateNSView(_ field: NSTextField, context: Context) {
    let restyle = context.coordinator.parent.palette != palette
    context.coordinator.parent = self
    if field.stringValue != text { field.stringValue = text }
    if restyle { style(field) }
  }

  private func style(_ field: NSTextField) {
    let font = Typeface.sans(fontSize)
    field.font = font
    field.textColor = palette.foreground.nsColor
    field.placeholderAttributedString = NSAttributedString(
      string: placeholder,
      attributes: [.font: font, .foregroundColor: palette.mutedForeground.nsColor])
  }

  @MainActor
  final class Coordinator: NSObject, NSTextFieldDelegate {
    var parent: FocusField

    init(_ parent: FocusField) { self.parent = parent }

    func controlTextDidChange(_ notification: Notification) {
      guard let field = notification.object as? NSTextField else { return }
      if parent.text != field.stringValue { parent.text = field.stringValue }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      if selector == #selector(NSResponder.insertNewline(_:)), let onSubmit = parent.onSubmit {
        onSubmit()
        return true
      }
      return false
    }
  }

  final class AutoFocusField: NSTextField {
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      guard window != nil else { return }
      DispatchQueue.main.async { [weak self] in
        guard let self, let window = self.window else { return }
        window.makeFirstResponder(self)
        // The caret goes to the end, without the text selected.
        self.currentEditor()?.selectedRange = NSRange(location: self.stringValue.count, length: 0)
      }
    }
  }
}
