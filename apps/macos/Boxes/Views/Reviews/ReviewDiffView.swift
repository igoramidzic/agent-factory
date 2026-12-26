import SwiftUI

/// The files a merge request changes, and how. Follows the web app's `review-diff.tsx`.
struct ReviewDiffView: View {
  let review: ReviewModel
  let pin: ReviewPin
  let diff: ReviewDiff
  @Environment(\.palette) private var palette
  @State private var revision = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("GitLab diff · version \(String(pin.version))")
        .font(.app(14, .semibold))
        .accessibilityAddTraits(.isHeader)
      VStack(alignment: .leading, spacing: 4) {
        Button {
          revision.toggle()
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "chevron.right")
              .font(.system(size: 9, weight: .medium))
              .rotationEffect(.degrees(revision ? 90 : 0))
            Text("Revision details")
          }
          .foregroundStyle(palette.mutedForeground.color)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(revision ? "Expanded" : "Collapsed")
        if revision {
          Text("Base \(pin.base)\nStart \(pin.start)\nHead \(pin.head)")
            .font(.mono(12))
            .lineSpacing(3)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      if diff.partial { Text("Partial diff. Some changes are unavailable here.") }
      FittedScroll(limit: 160) {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(Array(diff.files.enumerated()), id: \.offset) { index, file in
            ReviewLink(file.newPath) { review.jump(to: .file(index)) }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Changed files")
      ForEach(Array(diff.files.enumerated()), id: \.offset) { index, file in
        ReviewPatch(file: file, spot: review.spot, ringed: review.spot == .file(index))
          .id(ReviewSpot.file(index))
      }
      // What someone picked in one version means nothing in the next.
      .id(pin.version)
    }
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
  }
}

/// One file's changes. Long lines scroll sideways, and only the rows near the ones in view are
/// drawn: a diff can be thousands of lines long.
private struct ReviewPatch: View {
  let file: ReviewDiff.File
  let spot: ReviewSpot?
  let ringed: Bool
  @Environment(\.palette) private var palette
  @State private var selected: String?
  @State private var near = 0..<ReviewPatch.step
  @State private var textWidth: CGFloat = 0
  @State private var width: CGFloat = 0

  private static let lineHeight: CGFloat = 20
  private static let gutter: CGFloat = 48
  /// Rows are brought in this many at a time.
  private static let step = 40

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(file.status).foregroundStyle(palette.mutedForeground.color)
        Text(file.oldPath == file.newPath ? file.newPath : file.oldPath + " → " + file.newPath)
          .font(.mono(12))
          .foregroundStyle(palette.foreground.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      .font(.app(13))
      .padding(8)
      .background(palette.muted.color.opacity(0.6), ignoresSafeAreaEdges: [])
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      if let omitted = file.omitted {
        Text("Patch " + omitted)
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(12)
      }
      if !file.lines.isEmpty { lines }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay {
      Rectangle().strokeBorder((ringed ? palette.ring : palette.border).color, lineWidth: 1)
        .allowsHitTesting(false)
    }
    .onChange(of: file, initial: true) {
      // Measured, not counted: characters outside the font are wider than its own.
      let longest = file.lines.max { $0.text.utf16.count < $1.text.utf16.count }?.text ?? ""
      textWidth = ceil(
        (longest.replacingOccurrences(of: "\t", with: "        ") as NSString)
          .size(withAttributes: [.font: Typeface.mono(12)]).width * 1.02)
    }
  }

  /// The row that was jumped to, if it is in this file.
  private var target: Int? {
    guard case .line(let anchor) = spot else { return nil }
    return file.row(of: anchor)
  }

  private var lines: some View {
    let height = CGFloat(file.lines.count) * Self.lineHeight
    let row = max(width, Self.gutter * 2 + textWidth + 12)
    let shown = near.clamped(to: 0..<file.lines.count)
    let target = target
    let scrolls = row > width
    // Where scroll bars are always shown, one goes under the lines, not over the last of them.
    let bar =
      scrolls && NSScroller.preferredScrollerStyle == .legacy
      ? NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy) : 0
    return ScrollView(.horizontal) {
      ZStack(alignment: .topLeading) {
        Color.clear.frame(width: row, height: height)
        VStack(alignment: .leading, spacing: 0) {
          ForEach(shown, id: \.self) { index in line(index, target: index == target) }
        }
        .frame(width: row, alignment: .leading)
        .padding(.top, CGFloat(shown.lowerBound) * Self.lineHeight)
      }
    }
    .scrollDisabled(!scrolls)
    .scrollIndicators(scrolls ? .automatic : .never)
    .frame(height: height + bar)
    // The row itself may be far from what is drawn, so its place is marked. Outside the lines,
    // as only the view that scrolls sideways would go to a mark within it.
    .overlay(alignment: .topLeading) {
      if let target, case .line(let anchor) = spot {
        VStack(spacing: 0) {
          Color.clear.frame(width: 1, height: CGFloat(target) * Self.lineHeight)
          Color.clear.frame(width: 1, height: Self.lineHeight).id(ReviewSpot.line(anchor))
        }
        .allowsHitTesting(false)
      }
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
    .onGeometryChange(for: Range<Int>.self) { proxy in
      let view = proxy.bounds(of: .scrollView(axis: .vertical)) ?? .zero
      let first = Int((view.minY / Self.lineHeight / CGFloat(Self.step)).rounded(.down)) - 1
      let last = Int((view.maxY / Self.lineHeight / CGFloat(Self.step)).rounded(.up)) + 1
      return max(0, first) * Self.step..<max(1, last) * Self.step
    } action: {
      near = $0
    }
  }

  private func line(_ index: Int, target: Bool) -> some View {
    let line = file.lines[index]
    let picked = selected == "old\(index)" || selected == "new\(index)"
    return HStack(spacing: 0) {
      number(line.old, side: "old", index: index)
      number(line.new, side: "new", index: index)
      Text(line.text)
        .foregroundStyle(
          (line.old == nil && line.new == nil ? palette.mutedForeground : palette.foreground).color
        )
        .padding(.trailing, 12)
      Spacer(minLength: 0)
    }
    .font(.mono(12))
    .lineLimit(1)
    .frame(height: Self.lineHeight)
    .background(
      picked || target ? palette.primary.color.opacity(0.2) : fill(line),
      ignoresSafeAreaEdges: [])
  }

  @ViewBuilder
  private func number(_ value: Int?, side: String, index: Int) -> some View {
    if let value {
      let id = side + String(index)
      LineNumber(value: value) { selected = id }
        .frame(width: Self.gutter, height: Self.lineHeight)
        .accessibilityLabel(
          "\(side) \(side == "old" ? file.oldPath : file.newPath) line \(String(value))"
        )
        .accessibilityAddTraits(selected == id ? .isSelected : [])
    } else {
      Color.clear.frame(width: Self.gutter, height: 1)
    }
  }

  private func fill(_ line: ReviewDiff.Line) -> Color {
    switch (line.old, line.new) {
    case (nil, nil): palette.info.color.opacity(0.1)
    case (nil, _): palette.positive.color.opacity(0.1)
    case (_, nil): palette.negative.color.opacity(0.1)
    default: .clear
    }
  }
}

/// A line's number, which marks the line when it is clicked.
private struct LineNumber: View {
  let value: Int
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      Text(String(value))
        .underline(hovering)
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.trailing, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
  }
}
