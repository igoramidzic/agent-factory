import SwiftUI

/// Lays views out in lines, going on to the next when one is full, as text does.
struct PanelFlow: SwiftUI.Layout {
  var spacing: CGFloat = 8
  var lineSpacing: CGFloat = 4

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let lines = lines(subviews, width: proposal.width ?? .infinity)
    return CGSize(
      width: lines.map(\.width).max() ?? 0,
      height: lines.map(\.height).reduce(0, +) + lineSpacing * CGFloat(max(0, lines.count - 1)))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var y = bounds.minY
    for line in lines(subviews, width: bounds.width) {
      var x = bounds.minX
      for (index, size) in line.items {
        subviews[index].place(
          at: CGPoint(x: x, y: y + (line.height - size.height) / 2),
          proposal: ProposedViewSize(size))
        x += size.width + spacing
      }
      y += line.height + lineSpacing
    }
  }

  private struct Line {
    var items: [(Int, CGSize)] = []
    var width: CGFloat = 0
    var height: CGFloat = 0
  }

  private func lines(_ subviews: Subviews, width: CGFloat) -> [Line] {
    var lines: [Line] = []
    var line = Line()
    for index in subviews.indices {
      var size = subviews[index].sizeThatFits(.unspecified)
      // What is wider than a whole line gets one, and wraps or is cut off inside it.
      if size.width > width {
        size = subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil))
      }
      let next = line.items.isEmpty ? size.width : line.width + spacing + size.width
      if !line.items.isEmpty, next > width {
        lines.append(line)
        line = Line()
      }
      line.width = line.items.isEmpty ? size.width : line.width + spacing + size.width
      line.height = max(line.height, size.height)
      line.items.append((index, size))
    }
    if !line.items.isEmpty { lines.append(line) }
    return lines
  }
}

/// Something went wrong in a tool, with the way to try again beside it.
struct PanelProblem: View {
  let message: String
  var retry: (() -> Void)?
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) {
      Text(message)
        .font(.app(13))
        .foregroundStyle(palette.negative.color)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
      if let retry {
        Button("Retry", action: retry)
          .buttonStyle(.app(.outline, height: 28, padding: 10, fontSize: 13))
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .overlay { Rectangle().strokeBorder(palette.negative.color.opacity(0.4), lineWidth: 1) }
    .accessibilityElement(children: .contain)
  }
}

/// Lines that stand in for text still on its way.
struct SkeletonLines: View {
  var widths: [CGFloat] = [1, 5 / 6, 2 / 3]
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var dim = false

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      ForEach(widths.indices, id: \.self) { index in
        GeometryReader { geometry in
          Rectangle().fill(palette.muted.color).frame(width: geometry.size.width * widths[index])
        }
        .frame(height: 12)
      }
    }
    .opacity(dim ? 0.5 : 1)
    .onAppear {
      guard !reduceMotion else { return }
      withAnimation(.easeInOut(duration: 1).repeatForever(autoreverses: true)) { dim = true }
    }
    .accessibilityHidden(true)
  }
}

/// Text that opens its address in the browser, and shows it is a link while pointed at.
struct PanelLink: View {
  let title: String
  let url: URL
  var size: CGFloat = 12
  @State private var hovering = false

  var body: some View {
    Button {
      NSWorkspace.shared.open(url)
    } label: {
      Text(title).font(.app(size)).underline(hovering).lineLimit(1)
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help(url.absoluteString)
    .accessibilityAddTraits(.isLink)
  }
}

extension String {
  /// An address that can be opened in the browser, and nothing that would start another app.
  var webURL: URL? {
    guard let url = URL(string: self), url.scheme == "https" || url.scheme == "http",
      url.host() != nil
    else { return nil }
    return url
  }
}

extension Font {
  /// Geist has no italic, so its letters are leaned, as a browser does.
  static func slanted(_ font: NSFont) -> Font {
    let lean = AffineTransform(m11: 1, m12: 0, m21: 0.2, m22: 1, tX: 0, tY: 0)
    let descriptor = font.fontDescriptor.withMatrix(lean)
    return Font(NSFont(descriptor: descriptor, size: font.pointSize) ?? font)
  }
}
