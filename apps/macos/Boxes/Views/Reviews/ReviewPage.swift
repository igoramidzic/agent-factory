import SwiftUI

/// One merge request: whether it can be merged, its jobs, its diff and discussions, and the
/// chat about it. Follows the web app's `pages/reviews.tsx`.
struct ReviewPage: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var review: ReviewModel
  /// The height of what scrolls past, of both columns, and of the chat beside them.
  @State private var viewport: CGFloat = 600
  @State private var columns: CGFloat = 0
  @State private var chatHeight: CGFloat = 0

  init(key: ReviewKey, api: ReviewAPI) {
    _review = State(initialValue: ReviewModel(key: key, api: api))
  }

  /// Room for the chat beside the diff. Otherwise it goes above it.
  private var wide: Bool { model.pageWidth >= 1000 }

  var body: some View {
    VStack(spacing: 0) {
      PaneHeader { Spacer() }
      ScrollViewReader { proxy in
        ScrollView {
          VStack(alignment: .leading, spacing: 16) {
            top
            if let shown = review.live.data { content(shown) }
          }
          .frame(maxWidth: 1232, alignment: .leading)
          .padding(.horizontal, 24)
          .padding(.top, 8)
          .padding(.bottom, 48)
          .frame(maxWidth: .infinity)
        }
        .settled(width: model.pageWidth)
        .onChange(of: review.jumps) {
          guard let spot = review.spot else { return }
          // A file is longer than the page, so its top is what to look at.
          var anchor = UnitPoint.center
          if case .file = spot { anchor = .top }
          // Once the place itself is drawn.
          DispatchQueue.main.async { proxy.scrollTo(spot, anchor: anchor) }
        }
      }
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        viewport = $0
      }
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .onAppear { review.live.start() }
    .onDisappear { review.live.stop() }
    .onChange(of: model.refreshes) { review.live.refresh() }
  }

  private var top: some View {
    HStack(spacing: 8) {
      Button {
        model.route = .reviews(nil)
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "arrow.left").font(.system(size: 12))
          Text("Reviews")
        }
      }
      .buttonStyle(.app(.ghost, height: 28, padding: 6, fontSize: 13))
      .padding(.leading, -6)
      Spacer(minLength: 0)
      ReviewRefresh(live: review.live)
    }
  }

  @ViewBuilder
  private func content(_ shown: ReviewModel.Shown) -> some View {
    let detail = shown.detail
    ReviewHeader(detail: detail)
    readiness(detail)
    ReviewJobs(review: review, detail: detail)
    if wide {
      HStack(alignment: .top, spacing: 24) {
        main(shown)
        chat(shown)
          .frame(width: 336)
          .onGeometryChange(for: CGFloat.self) {
            $0.size.height
          } action: {
            chatHeight = $0
          }
          // It stays in view as the diff scrolls past, and stops at the diff's end.
          .visualEffect { [room = max(0, columns - chatHeight)] content, proxy in
            let top = proxy.frame(in: .scrollView(axis: .vertical)).minY
            return content.offset(y: min(max(0, 16 - top), room))
          }
      }
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        columns = $0
      }
    } else {
      VStack(alignment: .leading, spacing: 24) {
        ReviewChatView(review: review, shown: shown)
        main(shown)
      }
    }
  }

  private func chat(_ shown: ReviewModel.Shown) -> some View {
    FittedScroll(limit: max(200, viewport * 0.9)) {
      ReviewChatView(review: review, shown: shown)
    }
  }

  private func readiness(_ detail: ReviewDetail) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Hairline()
      WrappingRow(spacing: 32, lineSpacing: 12) {
        ForEach(ReviewText.readiness(detail)) { fact in
          VStack(alignment: .leading, spacing: 4) {
            Text(fact.name).foregroundStyle(palette.mutedForeground.color)
            Text(fact.value).font(.app(13, .medium)).foregroundStyle(palette.foreground.color)
          }
          .font(.app(13))
          .accessibilityElement(children: .combine)
        }
      }
      .padding(.vertical, 14)
      Hairline()
    }
  }

  private func main(_ shown: ReviewModel.Shown) -> some View {
    let detail = shown.detail
    return VStack(alignment: .leading, spacing: 20) {
      if let pin = detail.pin, let diff = shown.diff {
        ReviewDiffView(review: review, pin: pin, diff: diff)
      } else {
        Text(
          detail.fork
            ? "Fork reviews are unsupported. Inspect this change in GitLab."
            : "The current diff is unavailable or still being prepared. Refresh to try again."
        )
        .font(.app(14))
        .foregroundStyle(palette.foreground.color)
        .fixedSize(horizontal: false, vertical: true)
      }
      ReviewDiscussions(review: review, shown: shown)
    }
    .frame(maxWidth: .infinity, alignment: .topLeading)
  }
}

private struct ReviewHeader: View {
  let detail: ReviewDetail
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(alignment: .bottom, spacing: 12) {
      VStack(alignment: .leading, spacing: 4) {
        Text((detail.draft ? "Draft · " : "") + detail.title)
          .font(.app(20, .semibold))
          .tracking(-0.3)
          .foregroundStyle(palette.foreground.color)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
        Group {
          Text("\(detail.slug) !\(String(detail.iid)) · \(detail.state) · @\(detail.author)")
          Text(
            "\(detail.source) → \(detail.target) · \(detail.head.map { String($0.prefix(12)) } ?? "Head unknown")"
          )
          .font(.mono(12))
          Text(
            "Created \(ReviewText.date(detail.created)) · Updated \(ReviewText.date(detail.updated))"
          )
        }
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
      }
      .textSelection(.enabled)
      Spacer(minLength: 0)
      Button {
        openWeb(detail.url)
      } label: {
        HStack(spacing: 6) {
          Text("Open in GitLab")
          Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .medium))
        }
      }
      .buttonStyle(.app(.outline))
    }
  }
}

/// As tall as its content up to `limit`, and scrolls beyond that.
struct FittedScroll<Content: View>: View {
  let limit: CGFloat
  @ViewBuilder var content: () -> Content
  @State private var height: CGFloat = 0

  var body: some View {
    ScrollView {
      content()
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: {
          height = $0
        }
    }
    .scrollDisabled(height <= limit)
    .frame(height: min(max(height, 1), limit))
  }
}
