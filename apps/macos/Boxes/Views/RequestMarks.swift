import SwiftUI

/// How a pull or merge request looks wherever one is named: its state's icon, word and colour.
/// Follows the web app's `chat-requests.tsx`.
struct RequestLook {
  var label: String
  var icon: String
  var tone: Tone

  enum Tone {
    case positive, negative, muted, merged

    func color(_ palette: Palette) -> Color {
      switch self {
      case .positive: palette.positive.color
      case .negative: palette.negative.color
      case .muted: palette.mutedForeground.color
      // Purple, as both hosts' users know it.
      case .merged: RGB(hex: palette.isDark ? 0xa684ff : 0x7f22fe).color
      }
    }
  }

  /// `state` is "open", "merged", "closed" or nil where the host could not be asked.
  init(state: String?, draft: Bool) {
    switch state {
    case "open" where draft:
      self.init(label: "Draft", icon: "circle.dashed", tone: .muted)
    case "open": self.init(label: "Open", icon: "arrow.triangle.pull", tone: .positive)
    case "merged": self.init(label: "Merged", icon: "arrow.triangle.merge", tone: .merged)
    case "closed": self.init(label: "Closed", icon: "xmark.circle", tone: .negative)
    default: self.init(label: "State unavailable", icon: "arrow.triangle.pull", tone: .muted)
    }
  }

  private init(label: String, icon: String, tone: Tone) {
    self.label = label
    self.icon = icon
    self.tone = tone
  }

  init(_ request: ChatRequest) { self.init(state: request.state, draft: request.draft) }

  /// An open request says how its checks are doing, when there is something to say.
  static func status(_ request: ChatRequest) -> RequestLook {
    var look = RequestLook(request)
    guard request.state == "open" else { return look }
    if request.checks == "failed" {
      look.label = "Checks failed"
      look.tone = .negative
    } else if request.isChecking {
      look.label = "Checks running"
    }
    return look
  }
}

/// On a chat's row: the state of the request it opened or pushed to, and how many there are.
struct ChatRequestMark: View {
  let requests: [ChatRequest]
  @Environment(\.palette) private var palette

  var body: some View {
    if let lead = ChatRequest.byState(requests).first {
      let look = RequestLook(lead)
      HStack(spacing: 4) {
        Image(systemName: look.icon)
          .font(.system(size: 11, weight: .medium))
          .foregroundStyle(look.tone.color(palette))
        if requests.count > 1 {
          Text("\(requests.count)")
            .font(.app(12))
            .monospacedDigit()
            .foregroundStyle(palette.mutedForeground.color)
        }
      }
      .accessibilityLabel(
        requests.map { "\($0.name) \(RequestLook.status($0).label.lowercased())" }
          .joined(separator: ", "))
    }
  }
}

/// Beside the mark while it is pointed at: each request, which opens on its host.
struct ChatRequestCard: View {
  let requests: [ChatRequest]
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(ChatRequest.byState(requests), id: \.url) { request in
        let look = RequestLook.status(request)
        Button {
          if let url = URL(string: request.url) { NSWorkspace.shared.open(url) }
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            Text(request.title ?? "\(request.repository) \(request.name)")
              .font(.app(13))
              .foregroundStyle(palette.foreground.color)
              .lineLimit(1)
            HStack(spacing: 6) {
              Image(systemName: look.icon).font(.system(size: 10, weight: .medium))
                .foregroundStyle(look.tone.color(palette))
              Text(look.label).foregroundStyle(look.tone.color(palette))
              Text("·")
              Text(request.repository).lineLimit(1).truncationMode(.middle)
              Text(request.name)
              Spacer(minLength: 8)
              if let additions = request.additions, let deletions = request.deletions {
                LineCounts(additions: additions, deletions: deletions)
              }
            }
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color)
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
          .rowHighlight()
        }
        .buttonStyle(.plain)
      }
    }
    .padding(4)
    .frame(width: 352)
  }
}
