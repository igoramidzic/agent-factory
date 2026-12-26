import AppKit
import SwiftUI

/// The commands, skills, plugins and files on offer, over the message box. It is no floating
/// surface: the message box keeps the keyboard while it is open. Follows the web app's
/// `slash-commands.tsx`.
struct SuggestionList: View {
  let shown: ComposerSuggestions.Shown
  /// How tall it can be before it scrolls.
  let room: CGFloat
  /// Between the list and the box, where a click is still on neither.
  let inset: CGFloat
  let onPoint: (ComposerSuggestions.Choice) -> Void
  let onRun: (ComposerSuggestions.Choice) -> Void
  let onLeave: () -> Void
  @Environment(\.palette) private var palette
  @State private var clicks: Any?
  @State private var frame = CGRect.zero

  private static let row: CGFloat = 28

  /// Known from its rows, so that it opens at its full height at once.
  private var height: CGFloat {
    let rows = shown.groups.reduce(CGFloat(8)) { sum, group in
      sum + Self.row + (group.status == nil ? 0 : Self.row) + CGFloat(group.choices.count) * Self.row
    }
    return max(Self.row * 2, min(rows, room))
  }

  var body: some View {
    ScrollViewReader { scroll in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(shown.groups.enumerated()), id: \.element.label) { _, group in
            Text(group.label)
              .font(.app(13, .medium))
              .foregroundStyle(palette.mutedForeground.color)
              .padding(.horizontal, 10)
              .frame(height: Self.row, alignment: .bottomLeading)
              .padding(.bottom, 0)
            if let status = group.status {
              Text(status)
                .font(.app(13))
                .foregroundStyle(palette.mutedForeground.color)
                .padding(.horizontal, 10)
                .frame(height: Self.row)
            }
            ForEach(group.choices, id: \.key) { choice in
              row(choice, active: shown.active?.key == choice.key).id(choice.key)
            }
          }
        }
        .padding(4)
      }
      .onChange(of: shown.active?.key) { _, key in
        if let key { scroll.scrollTo(key) }
      }
    }
    .frame(height: height)
    .frame(maxWidth: .infinity)
    .floatingPanel()
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Floating.space)) } action: {
      frame = $0
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(shown.label)
    .onAppear(perform: watch)
    .onDisappear {
      if let clicks { NSEvent.removeMonitor(clicks) }
      clicks = nil
    }
  }

  /// A press outside of the list and its box closes it.
  private func watch() {
    guard clicks == nil else { return }
    let leave = onLeave
    clicks = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { event in
      MainActor.assumeIsolated {
        guard let content = event.window?.contentView else { return }
        let point = CGPoint(
          x: event.locationInWindow.x, y: content.bounds.height - event.locationInWindow.y)
        let within = point.x >= frame.minX && point.x <= frame.maxX && point.y >= frame.minY
        if !within { leave() }
      }
      return event
    }
  }

  private func row(_ choice: ComposerSuggestions.Choice, active: Bool) -> some View {
    Button {
      onRun(choice)
    } label: {
      HStack(spacing: 10) {
        icon(choice).frame(width: 16)
        words(choice)
        Spacer(minLength: 0)
        if active {
          Image(systemName: "return")
            .font(.system(size: 10, weight: .medium))
            .foregroundStyle(palette.mutedForeground.color)
        }
      }
      .font(.app(13))
      .lineLimit(1)
      .padding(.horizontal, 10)
      .frame(height: Self.row)
      .background(active ? palette.tint(0.08) : .clear, ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
      .opacity(choice.enabled ? 1 : 0.6)
    }
    .buttonStyle(.plain)
    .onContinuousHover { phase in
      // Only a pointer that moves chooses. The list can open right under one that rests.
      if case .active = phase, NSApp.currentEvent?.type == .mouseMoved { onPoint(choice) }
    }
    .help(title(choice))
    .accessibilityAddTraits(active ? .isSelected : [])
  }

  private func title(_ choice: ComposerSuggestions.Choice) -> String {
    if case .file(let file) = choice { return file.name }
    return ""
  }

  @ViewBuilder
  private func icon(_ choice: ComposerSuggestions.Choice) -> some View {
    switch choice {
    case .plugin: JiraLogo(size: 14, brand: true)
    case .command(let command): symbol(command.icon)
    case .skill: symbol("scroll")
    case .file(let file): symbol(file.repository ? "folder" : "doc")
    }
  }

  private func symbol(_ name: String) -> some View {
    Image(systemName: name)
      .font(.system(size: 12))
      .foregroundStyle(palette.mutedForeground.color)
  }

  @ViewBuilder
  private func words(_ choice: ComposerSuggestions.Choice) -> some View {
    switch choice {
    case .command(let command):
      named(String(command.name.dropFirst()), command.label)
    case .skill(let skill): named(skill.skill, skill.label)
    case .file(let file):
      named(file.title, file.label)
    case .plugin(let plugin):
      named(
        plugin.demo == true ? "Jira demo" : "Jira",
        plugin.connected ? "Search and update issues" : "Connect in Settings",
        color: MentionLook.jiraBlue(palette))
    }
  }

  private func named(_ name: String, _ label: String, color: RGB? = nil) -> some View {
    HStack(spacing: 8) {
      Text(name).foregroundStyle((color ?? palette.foreground).color).layoutPriority(1)
      Text(label).foregroundStyle(palette.mutedForeground.color).truncationMode(.tail)
    }
  }
}

/// The keys that work while the list is open. They take the buttons' place.
struct SuggestionKeys: View {
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 4) {
      Kbd("↑")
      Kbd("↓")
      Text("Navigate")
      Kbd("Esc").padding(.leading, 6)
      Text("Dismiss")
    }
    .font(.app(13))
    .foregroundStyle(palette.mutedForeground.color)
    .fixedSize()
    .frame(height: 28)
    .accessibilityHidden(true)
  }
}
