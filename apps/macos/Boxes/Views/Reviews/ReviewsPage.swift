import SwiftUI

/// Merge requests on GitLab: the reader's own and those that wait for their review, and one of
/// them with its diff, jobs and discussions. Follows the web app's `pages/reviews.tsx`.
struct ReviewsPage: View {
  /// The merge request shown. Nil lists them.
  let key: ReviewKey?
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let api = Self.api(model)
    if let api, let key {
      ReviewPage(key: key, api: api).id(key)
    } else if let api {
      ReviewsList(api: api)
    } else {
      PageShell(title: "Reviews", width: 768) {
        Text("To use Reviews, sign in with GitLab on a factory with Reviews enabled.")
          .font(.app(14))
          .foregroundStyle(palette.foreground.color)
      }
    }
  }

  /// Nil where the server has no reviews for this person.
  private static func api(_ model: AppModel) -> ReviewAPI? {
    #if DEBUG
      if let sample = ReviewSample.asked { return sample }
    #endif
    return model.me?.reviewsAvailable == true ? model.client : nil
  }
}

/// The two lists, and a field to open any merge request by its address.
private struct ReviewsList: View {
  let api: ReviewAPI
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var url = ""
  @State private var error = ""
  @State private var opening = false
  @State private var authored = false

  var body: some View {
    PageShell(
      title: "Reviews", description: "Inspect GitLab changes and discuss them in chat.", width: 768
    ) {
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 8) {
          TextBox(
            placeholder: "Paste a GitLab merge request URL", text: $url, limit: 1500, onSubmit: open
          )
          .accessibilityLabel("GitLab merge request URL")
          Button("Open", action: open).buttonStyle(.app(.primary)).disabled(opening)
        }
        if !error.isEmpty {
          Text(error)
            .font(.app(13))
            .foregroundStyle(palette.negative.color)
            .textSelection(.enabled)
        }
      }
      HStack(spacing: 4) {
        tab("Needs my review", authored: false)
        tab("Authored by me", authored: true)
      }
      ReviewInbox(authored: authored, api: api).id(authored)
    }
  }

  private func tab(_ title: String, authored: Bool) -> some View {
    Button(title) { self.authored = authored }
      .buttonStyle(.app(self.authored == authored ? .secondary : .ghost))
      .accessibilityAddTraits(self.authored == authored ? .isSelected : [])
  }

  private func open() {
    let address = url.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !opening, !address.isEmpty else { return }
    opening = true
    error = ""
    Task {
      defer { opening = false }
      do {
        let key = try await api.openReview(url: address)
        // The reader may have gone elsewhere meanwhile.
        if case .reviews = model.route { model.route = .reviews(key) }
      } catch {
        self.error = errorMessage(error)
      }
    }
  }
}

/// The merge requests that wait for the reader, or the reader's own.
private struct ReviewInbox: View {
  let authored: Bool
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var live: LiveReview<ReviewList>

  init(authored: Bool, api: ReviewAPI) {
    self.authored = authored
    _live = State(
      initialValue: LiveReview(load: { prior, more in
        var page = try await api.reviews(authored: authored, page: more ? prior?.next ?? 1 : 1)
        guard more, let prior else { return page }
        // One that moved to the next page since is listed once, as it is now.
        let fresh = Dictionary(page.items.map { ($0.key, $0) }, uniquingKeysWith: { $1 })
        let known = Set(prior.items.map(\.key))
        page.items =
          prior.items.map { fresh[$0.key] ?? $0 } + page.items.filter { !known.contains($0.key) }
        return page
      }))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 8) {
        Text(authored ? "Your merge requests" : "Requested reviews")
          .font(.app(14, .semibold))
          .foregroundStyle(palette.foreground.color)
        Spacer(minLength: 0)
        ReviewRefresh(live: live)
      }
      if let list = live.data {
        if list.items.isEmpty {
          Text("No open merge requests here.")
            .font(.app(14))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(.vertical, 24)
        } else {
          LazyVStack(spacing: 0) {
            Hairline()
            ForEach(list.items) { item in
              InboxRow(item: item) { model.route = .reviews(item.key) }
              Hairline()
            }
          }
        }
        if list.next != nil {
          Button {
            live.refresh(more: true)
          } label: {
            Text("Load more").frame(maxWidth: .infinity)
          }
          .buttonStyle(.app(.outline))
          .disabled(live.loading)
        }
      }
    }
    .onAppear { live.start() }
    .onDisappear { live.stop() }
    .onChange(of: model.refreshes) { live.refresh() }
  }
}

private struct InboxRow: View {
  let item: ReviewRow
  let open: () -> Void
  @Environment(\.palette) private var palette

  var body: some View {
    Button(action: open) {
      HStack(alignment: .top, spacing: 12) {
        Image(systemName: "arrow.triangle.pull")
          .font(.system(size: 13))
          .foregroundStyle(palette.mutedForeground.color)
          .frame(width: 16)
          .padding(.top, 2)
        VStack(alignment: .leading, spacing: 4) {
          (Text(item.draft ? "Draft  " : "").foregroundStyle(palette.mutedForeground.color)
            + Text(item.title).foregroundStyle(palette.foreground.color))
            .font(.app(14, .medium))
          Text(
            "\(item.slug) !\(String(item.iid)) · @\(item.author) · Updated \(ReviewText.date(item.updated))"
          )
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 14)
      .rowHighlight()
    }
    .buttonStyle(.plain)
  }
}

/// What a page that reads from GitLab is doing, and a button to read it again.
struct ReviewRefresh<Value>: View {
  let live: LiveReview<Value>
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) {
      if !live.error.isEmpty {
        Text(live.error)
          .foregroundStyle(palette.negative.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      if live.loading {
        Text("Loading…").foregroundStyle(palette.mutedForeground.color)
      }
      Button {
        live.refresh()
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "arrow.clockwise").font(.system(size: 11, weight: .medium))
          Text("Refresh")
        }
      }
      .buttonStyle(.app(.outline, height: 28))
    }
    .font(.app(13))
  }
}
