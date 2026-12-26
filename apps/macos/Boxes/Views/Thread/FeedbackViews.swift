import SwiftUI

// What people think of an answer or a chat. Follows the web app's `components/feedback.tsx`.

/// A thumb up in front and one down behind it, as one square icon.
private struct ThumbsIcon: View {
  var size: CGFloat = 14

  private static let up =
    "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88"
  private static let down =
    "M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88"

  var body: some View {
    Canvas { context, canvas in
      context.scaleBy(x: canvas.width / 24, y: canvas.height / 24)
      let line = StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round)
      let front = CGAffineTransform(scaleX: 0.68, y: 0.68)
      let up = SVGPath.path(Self.up)
      context.drawLayer { behind in
        let place = CGAffineTransform(translationX: 7.68, y: 7.68).scaledBy(x: 0.68, y: 0.68)
        let thin = StrokeStyle(lineWidth: 2.6 * 0.68, lineCap: .round, lineJoin: .round)
        behind.stroke(
          SVGPath.path(Self.down).applying(place), with: .foreground, style: thin)
        behind.stroke(SVGPath.path("M17 14V2").applying(place), with: .foreground, style: thin)
        // A gap between the two.
        behind.blendMode = .destinationOut
        behind.fill(up.applying(front), with: .color(.black))
        behind.stroke(
          up.applying(front), with: .color(.black), style: StrokeStyle(lineWidth: 5 * 0.68))
      }
      context.concatenate(front)
      context.stroke(up, with: .foreground, style: line)
      context.stroke(SVGPath.path("M7 10v12"), with: .foreground, style: line)
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// Rates what the agent said, under it. `seq` is the event that ended the response.
struct RateResponse: View {
  let seq: Int
  @Environment(AppModel.self) private var model
  @Environment(ChatModel.self) private var chat: ChatModel?
  @Environment(\.palette) private var palette

  var body: some View {
    if let chat {
      let rated = chat.feedback.rating(seq)
      MenuButton(id: "rate-\(chat.id)-\(seq)", width: 176, entries: { entries(chat, rated) }) { _ in
        Group {
          switch rated {
          case .good: Image(systemName: "hand.thumbsup.fill").font(.system(size: 11))
          case .bad: Image(systemName: "hand.thumbsdown.fill").font(.system(size: 11))
          default: ThumbsIcon()
          }
        }
        .foregroundStyle(palette.mutedForeground.color)
      }
      .buttonStyle(.icon(size: 24))
      .help(rated == .good ? "Good response" : rated == .bad ? "Bad response" : "Rate response")
      .accessibilityLabel("Rate response")
      .task { await chat.feedback.load() }
    }
  }

  private func entries(_ chat: ChatModel, _ rated: ChatFeedback.Rating?) -> [MenuEntry] {
    func rate(_ title: String, _ rating: ChatFeedback.Rating, _ icon: String) -> MenuEntry {
      .item(title, icon: rating == rated ? icon + ".fill" : icon) {
        // That alone is feedback. The dialog only adds to it.
        if rating != rated { model.rate(chat, seq, rating) }
        model.sharingFeedback = .init(chat: chat.id, seq: seq, rating: rating)
      }
    }
    var entries = [
      rate("Good response", .good, "hand.thumbsup"), rate("Bad response", .bad, "hand.thumbsdown"),
    ]
    if rated != nil {
      entries += [
        .separator,
        .item("Remove feedback", icon: "arrow.uturn.backward") { model.rate(chat, seq, nil) },
      ]
    }
    return entries
  }
}

extension AppModel {
  /// Rates a response, or takes that back.
  func rate(_ chat: ChatModel, _ seq: Int, _ rating: ChatFeedback.Rating?) {
    Task {
      do { try await chat.feedback.save(seq, rating) } catch {
        toast(errorMessage(error), isError: true)
      }
    }
  }

  var checkInQuiet: CheckInQuiet { CheckInQuiet(server: serverURL, user: user?.id ?? "") }
}

/// More about a rating that has been given already. Closing it leaves the rating as it is.
struct ShareFeedbackView: View {
  let sharing: ChatFeedback.Sharing
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var reasons: Set<String> = []
  @State private var details = ""
  @State private var error: String?
  @State private var saving = false
  @State private var before: Feedback?

  private static let most = 2000
  private static let order = ["task", "instructions", "quality", "speed", "autonomy", "other"]
  private static let labels: [ChatFeedback.Rating: [String: String]] = [
    .good: [
      "task": "Solved my task", "instructions": "Followed my instructions",
      "quality": "Good code or output", "speed": "Fast and efficient",
      "autonomy": "Useful autonomy", "other": "Other",
    ],
    .fine: [
      "task": "Solving my task", "instructions": "Following instructions",
      "quality": "Code or output quality", "speed": "Speed", "autonomy": "Autonomy",
      "other": "Other",
    ],
    .bad: [
      "task": "Didn’t solve my task", "instructions": "Ignored my instructions",
      "quality": "Poor code or output", "speed": "Slow or inefficient",
      "autonomy": "Too much or too little autonomy", "other": "Other",
    ],
  ]

  private var ready: Bool {
    let said = !reasons.isEmpty || !details.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    // What was said before can be emptied.
    let cleared = before.map { !$0.reasons.isEmpty || !$0.details.isEmpty } ?? false
    return !saving && (said || cleared)
  }

  var body: some View {
    DialogShell(title: "Share feedback", width: 512, locked: saving) {
      model.sharingFeedback = nil
    } content: {
      VStack(alignment: .leading, spacing: 16) {
        WrappingRow(spacing: 8) {
          ForEach(Self.order, id: \.self) { reason in
            let chosen = reasons.contains(reason)
            Button {
              if chosen { reasons.remove(reason) } else { reasons.insert(reason) }
            } label: {
              HStack(spacing: 6) {
                Image(systemName: chosen ? "checkmark" : "plus").font(.system(size: 10))
                Text(Self.labels[sharing.rating]?[reason] ?? reason)
              }
            }
            .buttonStyle(.app(.outline, height: 32, fontSize: 14))
            .background(chosen ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
            .overlay {
              if chosen { Rectangle().strokeBorder(palette.foreground.color, lineWidth: 1) }
            }
            .accessibilityAddTraits(chosen ? .isSelected : [])
          }
        }
        PlainTextBox(
          label: "Details", placeholder: "Share details (optional)", text: $details,
          limit: Self.most, lines: 4...14)
        Text("The people who run Boxes can read this. Your messages in the chat are not included.")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
        if let error {
          Text(error).font(.app(13)).foregroundStyle(palette.negative.color)
        }
      }
    } footer: {
      Button("Submit") { Task { await submit() } }
        .buttonStyle(.app(.primary, height: 32, fontSize: 14))
        .disabled(!ready)
        .keyboardShortcut(.return, modifiers: .command)
        .help("Submit (⌘↵)")
    }
    .onAppear {
      // What was said with the same rating before can be added to. Another rating starts over.
      before = model.chat(sharing.chat).feedback.given?.first {
        $0.seq == sharing.seq && $0.rating == sharing.rating.rawValue
      }
      reasons = Set(before?.reasons ?? [])
      details = before?.details ?? ""
    }
  }

  private func submit() async {
    guard ready else { return }
    saving = true
    defer { saving = false }
    do {
      try await model.chat(sharing.chat).feedback.save(
        sharing.seq, sharing.rating, reasons: Self.order.filter(reasons.contains), details: details)
      model.toast("Thanks for the feedback")
      model.sharingFeedback = nil
    } catch {
      self.error = errorMessage(error)
    }
  }
}

/// Asks how the chat is going, on top of the message box.
struct SessionCheckIn: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let rated = chat.feedback.rating(nil)
    HStack(spacing: 4) {
      Text(rated == nil ? "How is Boxes doing so far this session?" : "Thanks!")
        .font(.app(14))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.trailing, 8)
      if let rated {
        Button("Tell us more") {
          model.sharingFeedback = .init(chat: chat.id, seq: nil, rating: rated)
        }
      } else {
        ForEach(ChatFeedback.Rating.allCases, id: \.self) { rating in
          Button(rating.rawValue.capitalized) {
            Task {
              do { try await chat.feedback.rate(rating, quiet: model.checkInQuiet) } catch {
                model.toast(errorMessage(error), isError: true)
              }
            }
          }
        }
      }
      Spacer(minLength: 0)
      Button {
        chat.feedback.dismiss(quiet: model.checkInQuiet)
      } label: {
        Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
          .foregroundStyle(palette.mutedForeground.color)
      }
      .buttonStyle(.icon(size: 28))
      .help("Dismiss")
      .accessibilityLabel("Dismiss session feedback")
    }
    .buttonStyle(.app(.ghost, height: 28, fontSize: 14))
    .padding(.vertical, 4)
    .padding(.leading, 12)
    .padding(.trailing, 6)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Session feedback")
  }
}

/// Lays its parts out in lines, like words.
struct WrappingRow: SwiftUI.Layout {
  var spacing: CGFloat = 8

  private func lines(_ width: CGFloat, _ subviews: LayoutSubviews) -> (size: CGSize, places: [CGPoint]) {
    var places: [CGPoint] = []
    var at = CGPoint.zero
    var height: CGFloat = 0
    var widest: CGFloat = 0
    for view in subviews {
      let size = view.sizeThatFits(.init(width: width.isFinite ? width : nil, height: nil))
      if at.x > 0, at.x + size.width > width {
        at = CGPoint(x: 0, y: at.y + height + spacing)
        height = 0
      }
      places.append(at)
      widest = max(widest, at.x + size.width)
      at.x += size.width + spacing
      height = max(height, size.height)
    }
    return (CGSize(width: widest, height: at.y + height), places)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: LayoutSubviews, cache: inout ()) -> CGSize {
    lines(proposal.width ?? .infinity, subviews).size
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: LayoutSubviews, cache: inout ()
  ) {
    for (view, place) in zip(subviews, lines(bounds.width, subviews).places) {
      view.place(
        at: CGPoint(x: bounds.minX + place.x, y: bounds.minY + place.y),
        proposal: .init(width: bounds.width, height: nil))
    }
  }
}
