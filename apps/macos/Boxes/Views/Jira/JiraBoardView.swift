import SwiftUI

/// The card that is being dragged and where it would land.
@MainActor
@Observable
final class JiraDrag {
  /// A column, or the place above one of its cards.
  struct Target: Equatable {
    var status: String
    var before: Int?
  }

  nonisolated static let space = "jira-board"

  private(set) var issue: JiraIssue?
  private(set) var point = CGPoint.zero
  private(set) var size = CGSize.zero
  private(set) var target: Target?
  /// Where on the card it was taken.
  @ObservationIgnored private var grip = CGSize.zero
  /// Escape gave the drag up, though the button is still down.
  @ObservationIgnored private var cancelled = false

  /// Where the columns and cards are drawn.
  @ObservationIgnored var columns: [String: CGRect] = [:]
  @ObservationIgnored var cards: [Int: CGRect] = [:]

  /// The corner the card is drawn at under the pointer.
  var origin: CGPoint { CGPoint(x: point.x - grip.width, y: point.y - grip.height) }

  func move(_ issue: JiraIssue, from start: CGPoint, to point: CGPoint, on board: [JiraIssue]) {
    if cancelled { return }
    if self.issue?.id != issue.id {
      let frame = cards[issue.id] ?? CGRect(origin: start, size: CGSize(width: 220, height: 80))
      grip = CGSize(width: start.x - frame.minX, height: start.y - frame.minY)
      size = frame.size
      self.issue = issue
    }
    self.point = point
    aim(on: board)
  }

  /// Finds what is under the pointer, which also changes as the board scrolls below it.
  func aim(on board: [JiraIssue]) {
    guard issue != nil else { return }
    let status = columns.first { $0.value.contains(point) }?.key
    let found = status.map { status in
      Target(
        status: status,
        before: board.first { $0.status == status && cards[$0.id]?.contains(point) == true }?.id)
    }
    if target != found { target = found }
  }

  /// The button came up. Gives the issue and where to put it, if it is over a column.
  func drop() -> (issue: JiraIssue, target: Target)? {
    defer {
      clear()
      cancelled = false
    }
    guard let issue, let target else { return nil }
    return (issue, target)
  }

  func cancel() {
    clear()
    cancelled = true
  }

  /// Lets go of a card that is no longer where it was taken from, as when someone else moved the
  /// issue. Its gesture went with it, so nothing else says that the drag is over.
  func check(_ board: [JiraIssue]) {
    guard let issue, board.first(where: { $0.id == issue.id })?.status != issue.status else {
      return
    }
    clear()
  }

  private func clear() {
    issue = nil
    target = nil
  }
}

/// Steps the board to its other columns.
struct JiraArrows: View {
  let step: (CGFloat) -> Void

  var body: some View {
    HStack(spacing: 4) {
      arrow("chevron.left", "Previous columns", -1)
      arrow("chevron.right", "Next columns", 1)
    }
  }

  private func arrow(_ icon: String, _ title: String, _ direction: CGFloat) -> some View {
    Button {
      step(direction)
    } label: {
      Image(symbol: icon).font(.system(size: 12, weight: .medium)).frame(width: 14)
    }
    .buttonStyle(.app(.outline, height: 28, padding: 7))
    .help(title)
    .accessibilityLabel(title)
  }
}

/// The board: a column for each status, and cards to open or drag from one to another. `top` is
/// what stands above it, given the buttons that step through the columns.
struct JiraColumns<Top: View>: View {
  let jira: JiraModel
  let issues: [JiraIssue]
  let narrow: Bool
  @ViewBuilder let top: (JiraArrows) -> Top
  @Environment(AppModel.self) private var model
  @State private var drag = JiraDrag()
  @State private var position = ScrollPosition()
  @State private var offset: CGFloat = 0
  @State private var reach: CGFloat = 0
  @State private var width: CGFloat = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      top(
        JiraArrows { direction in
          scroll(by: direction * (narrow ? 290 : 480), animated: true)
        })
      ScrollView(.horizontal) {
        HStack(alignment: .top, spacing: 10) {
          ForEach(JiraModel.columns, id: \.self) { status in
            JiraColumn(
              jira: jira, drag: drag, status: status,
              issues: issues.filter { $0.status == status }, all: issues
            )
            .frame(width: columnWidth)
          }
        }
        .padding(.horizontal, 24)
        .frame(maxHeight: .infinity, alignment: .top)
      }
      .scrollPosition($position)
      .onScrollGeometryChange(for: [CGFloat].self) {
        [$0.contentOffset.x, max(0, $0.contentSize.width - $0.containerSize.width)]
      } action: { _, now in
        offset = now[0]
        reach = now[1]
        drag.aim(on: issues)
      }
      .onGeometryChange(for: CGFloat.self) {
        $0.size.width
      } action: {
        width = $0
      }
      .padding(.bottom, 12)
    }
    .coordinateSpace(.named(JiraDrag.space))
    .overlay(alignment: .topLeading) {
      if let issue = drag.issue {
        JiraCard(jira: jira, issue: issue)
          .frame(width: drag.size.width)
          .shadow(color: .black.opacity(0.25), radius: 12, y: 6)
          .opacity(0.95)
          .offset(x: drag.origin.x, y: drag.origin.y)
          .allowsHitTesting(false)
          .accessibilityHidden(true)
      }
    }
    .onChange(of: issues) { drag.check(issues) }
    // The board comes along when a card is held at one of its ends.
    .task(id: drag.issue?.id) {
      while drag.issue != nil, !Task.isCancelled {
        if drag.point.x < 40 { scroll(by: -25) }
        if drag.point.x > width - 40 { scroll(by: 25) }
        try? await Task.sleep(for: .milliseconds(50))
      }
    }
    .watchKeys { event in
      guard event.keyCode == 53, drag.issue != nil else { return false }
      drag.cancel()
      return true
    }
  }

  private var columnWidth: CGFloat {
    let room = max(0, width - 48)
    // Every column fits a very wide window.
    return model.pageWidth >= 1540 ? (room - 60) / 7 : max(220, (room - 40) / 5)
  }

  private func scroll(by step: CGFloat, animated: Bool = false) {
    let next = min(max(0, offset + step), reach)
    guard next != offset else { return }
    if animated {
      withAnimation(.easeOut(duration: 0.25)) { position.scrollTo(x: next) }
    } else {
      position.scrollTo(x: next)
    }
  }
}

private struct JiraColumn: View {
  let jira: JiraModel
  let drag: JiraDrag
  let status: String
  let issues: [JiraIssue]
  /// Every issue the board shows, to find the one under a dragged card.
  let all: [JiraIssue]
  @Environment(\.palette) private var palette
  @State private var position = ScrollPosition()
  @State private var offset: CGFloat = 0
  @State private var reach: CGFloat = 0

  var body: some View {
    let over = drag.target?.status == status
    VStack(alignment: .leading, spacing: 0) {
      heading
      ScrollView {
        VStack(spacing: 6) {
          ForEach(issues) { issue in card(issue) }
          if issues.isEmpty {
            HStack(spacing: 6) {
              Image(systemName: "square.grid.3x3").font(.system(size: 12)).accessibilityHidden(true)
              Text(jira.filtered ? "No matching issues" : "Drop issues here")
            }
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(.vertical, 20)
            .frame(maxWidth: .infinity)
          }
        }
        .padding(.horizontal, 6)
        .padding(.top, 4)
        .padding(.bottom, 18)
      }
      .scrollPosition($position)
      .onScrollGeometryChange(for: [CGFloat].self) {
        [$0.contentOffset.y, max(0, $0.contentSize.height - $0.containerSize.height)]
      } action: { _, now in
        offset = now[0]
        reach = now[1]
        drag.aim(on: all)
      }
    }
    .frame(maxHeight: .infinity, alignment: .top)
    .background(
      over && drag.target?.before == nil ? palette.tint(0.09) : palette.muted.color.opacity(0.55),
      ignoresSafeAreaEdges: []
    )
    .overlay {
      if over && drag.target?.before == nil {
        Rectangle().strokeBorder(palette.foreground.color, lineWidth: 2).allowsHitTesting(false)
      }
    }
    .onGeometryChange(for: CGRect.self) {
      $0.frame(in: .named(JiraDrag.space))
    } action: {
      drag.columns[status] = $0
    }
    // A long column comes along as well.
    .task(id: over) {
      while over, !Task.isCancelled, let frame = drag.columns[status] {
        let step: CGFloat =
          drag.point.y < frame.minY + 60 ? -14 : drag.point.y > frame.maxY - 40 ? 14 : 0
        let next = min(max(0, offset + step), reach)
        if next != offset { position.scrollTo(y: next) }
        try? await Task.sleep(for: .milliseconds(50))
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(status)
  }

  private var heading: some View {
    HStack(spacing: 8) {
      Text(status).font(.app(13, .semibold)).foregroundStyle(palette.foreground.color).lineLimit(1)
      if status == "Done" {
        Image(systemName: "checkmark")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(palette.positive.color)
          .accessibilityHidden(true)
      }
      Text(String(issues.count)).font(.app(12)).foregroundStyle(palette.mutedForeground.color)
      Spacer(minLength: 0)
      Button {
        jira.create(in: status)
      } label: {
        Image(systemName: "plus").font(.system(size: 12, weight: .medium))
      }
      .buttonStyle(.icon(size: 24))
      .help("Create in " + status)
      .accessibilityLabel("Create in " + status)
    }
    .padding(.leading, 12)
    .padding(.trailing, 6)
    .frame(height: 38)
  }

  private func card(_ issue: JiraIssue) -> some View {
    let dragged = drag.issue?.id == issue.id
    return Button {
      jira.open(issue.id)
    } label: {
      JiraCard(jira: jira, issue: issue, dragged: dragged)
    }
    .buttonStyle(.plain)
    .highPriorityGesture(
      DragGesture(minimumDistance: 4, coordinateSpace: .named(JiraDrag.space))
        .onChanged { drag.move(issue, from: $0.startLocation, to: $0.location, on: all) }
        .onEnded { _ in
          if let drop = drag.drop() {
            jira.move(drop.issue, to: drop.target.status, before: drop.target.before)
          }
        }
    )
    .overlay(alignment: .top) {
      if drag.target?.before == issue.id {
        Rectangle().fill(palette.foreground.color).frame(height: 2).offset(y: -4)
          .allowsHitTesting(false)
      }
    }
    .onGeometryChange(for: CGRect.self) {
      $0.frame(in: .named(JiraDrag.space))
    } action: {
      drag.cards[issue.id] = $0
    }
  }
}

/// One issue on the board.
struct JiraCard: View {
  let jira: JiraModel
  let issue: JiraIssue
  /// It is on its way elsewhere, and this is the place it left.
  var dragged = false
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let count = jira.comments(issue.id).count
    VStack(alignment: .leading, spacing: 8) {
      Text(issue.summary)
        .font(.app(14))
        .lineSpacing(3)
        .foregroundStyle(palette.foreground.color)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
      if !issue.label.isEmpty { JiraLabel(text: issue.label) }
      HStack(spacing: 6) {
        JiraKind(kind: issue.kind)
        JiraKey(issue: issue)
        Spacer(minLength: 0)
        if count > 0 {
          HStack(spacing: 3) {
            Image(systemName: "bubble").font(.system(size: 11))
            Text(String(count)).font(.app(12, .medium))
          }
          .foregroundStyle(palette.mutedForeground.color)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel("\(count) comments")
        }
        JiraPriority(priority: issue.priority)
        JiraAvatar(person: jira.person(issue.assignee), you: issue.assignee == jira.user, size: 24)
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 11)
    .padding(.bottom, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background {
      Rectangle().fill(palette.background.color)
      Rectangle().fill(palette.tint(hovering ? 0.08 : palette.isDark ? 0.04 : 0))
    }
    .overlay {
      if dragged {
        Rectangle().strokeBorder(
          palette.mutedForeground.color, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
      } else {
        Rectangle().strokeBorder(palette.border.color, lineWidth: 1)
      }
    }
    .opacity(dragged ? 0.45 : 1)
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
  }
}

/// Every issue as a row, under its status.
struct JiraBacklog: View {
  let jira: JiraModel
  let issues: [JiraIssue]
  @Environment(\.palette) private var palette

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 18) {
        ForEach(JiraFields.statuses, id: \.self) { status in
          section(status, issues.filter { $0.status == status })
        }
      }
      .padding(.horizontal, 24)
      .padding(.bottom, 24)
    }
  }

  private func section(_ status: String, _ rows: [JiraIssue]) -> some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Text(status).font(.app(14, .semibold)).foregroundStyle(palette.foreground.color)
        Text(String(rows.count)).font(.app(12)).foregroundStyle(palette.mutedForeground.color)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 14)
      .frame(height: 38)
      .background(palette.muted.color.opacity(0.55), ignoresSafeAreaEdges: [])
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      ForEach(rows) { issue in
        Hairline()
        BacklogRow(jira: jira, issue: issue)
      }
      if status == "New" {
        Hairline()
        Button {
          jira.create(in: status)
        } label: {
          HStack(spacing: 8) {
            Image(systemName: "plus").font(.system(size: 12, weight: .medium))
            Text("Create issue").font(.app(14))
            Spacer(minLength: 0)
          }
          .foregroundStyle(palette.mutedForeground.color)
          .padding(.horizontal, 12)
          .frame(height: 38)
          .rowHighlight()
        }
        .buttonStyle(.plain)
      }
    }
    .overlay {
      Rectangle().strokeBorder(palette.border.color, lineWidth: 1).allowsHitTesting(false)
    }
  }
}

private struct BacklogRow: View {
  let jira: JiraModel
  let issue: JiraIssue
  @Environment(\.palette) private var palette
  @State private var hovering = false
  @State private var pointed = false

  var body: some View {
    HStack(spacing: 10) {
      Button {
        jira.open(issue.id)
      } label: {
        HStack(spacing: 10) {
          JiraKind(kind: issue.kind)
          JiraKey(issue: issue).frame(minWidth: 70, alignment: .leading)
          Text(issue.summary)
            .font(.app(14))
            .underline(pointed)
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
          Spacer(minLength: 0)
        }
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .onHover { pointed = $0 }
      if !issue.label.isEmpty {
        JiraLabel(text: issue.label).lineLimit(1).frame(maxWidth: 200, alignment: .trailing)
          .fixedSize()
      }
      JiraPriority(priority: issue.priority)
      JiraAvatar(person: jira.person(issue.assignee), you: issue.assignee == jira.user, size: 24)
      JiraSelect(
        id: "jira:status:\(issue.id)", label: "Status of CODI-" + String(issue.id),
        value: issue.status, options: JiraOption.statuses, user: jira.user, look: .status,
        fontSize: 12, onChange: { jira.move(issue, to: $0) }
      )
      .frame(width: 150)
    }
    .padding(.horizontal, 12)
    .frame(height: 42)
    .background(hovering ? palette.muted.color.opacity(0.4) : .clear, ignoresSafeAreaEdges: [])
    .onHover { hovering = $0 }
  }
}
