import SwiftUI

/// What the open pull or merge requests of the new chat's project need from the person who
/// opened them. They arrive while someone may be typing above, so draw them over the page,
/// where they move nothing. Follows the web app's `components/project-suggestions.tsx`.
struct SuggestionsView: View {
  let project: Project
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var list: SuggestionList?
  @State private var all = false

  private static let shown = 4

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let list, let data = list.data {
        let shown = all ? data.suggestions : Array(data.suggestions.prefix(Self.shown))
        ForEach(shown) { suggestion in
          SuggestionRow(
            suggestion: suggestion, named: project.repositories.count > 1,
            starting: list.starting == suggestion.id,
            disabled: model.creating || list.starting != nil,
            start: { list.start(suggestion, choice: model.draftModel?.choice) },
            dismiss: { list.dismiss(suggestion.id) })
        }
        if data.suggestions.count > shown.count {
          Button("Show \(data.suggestions.count - shown.count) more") { all = true }
            .buttonStyle(QuietButton())
            .padding(.leading, 36)
        }
        if shown.isEmpty, data.checking, data.checkedAt == nil {
          Text("Checking your open requests…")
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(.top, 6)
            .padding(.leading, 12)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Suggestions")
    .task {
      let list = SuggestionList(project: project.id, app: model)
      self.list = list
      #if DEBUG
        switch UserDefaults.standard.string(forKey: "snapshotOverlay") {
        case "suggestions": return list.debugShow(.sample)
        case "suggestions-starting": return list.debugShow(.sample, starting: "sample-1")
        case "suggestions-checking":
          return list.debugShow(ProjectSuggestions(suggestions: [], checking: true))
        default: break
        }
      #endif
      await list.follow()
    }
  }

  private struct QuietButton: ButtonStyle {
    @Environment(\.palette) private var palette
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
      configuration.label
        .font(.app(13))
        .foregroundStyle((hovering ? palette.foreground : palette.mutedForeground).color)
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
  }
}

/// One line under the message box. Choosing it starts the chat, so its label says what for.
private struct SuggestionRow: View {
  let suggestion: ProjectSuggestion
  /// Whether to say which repository it is in.
  let named: Bool
  let starting: Bool
  let disabled: Bool
  let start: () -> Void
  let dismiss: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let lit = starting || (hovering && !disabled)
    HStack(spacing: 4) {
      Button(action: start) {
        HStack(spacing: 8) {
          Group {
            if starting {
              Spinner(size: 12)
            } else {
              Image(systemName: "arrow.turn.up.right").font(.system(size: 12))
            }
          }
          .frame(width: 16)
          Text(suggestion.title).lineLimit(1).truncationMode(.tail).shimmer(starting)
        }
        .frame(maxHeight: .infinity)
        .padding(.leading, 12)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(disabled)
      .help(suggestion.reason)
      // The button for it only shows under the pointer.
      .accessibilityAction(named: "Dismiss") { if !disabled { dismiss() } }
      request.layoutPriority(1)
      // The whole row takes the click, apart from the link and the button on it.
      Color.clear.contentShape(Rectangle())
        .onTapGesture { if !disabled { start() } }
        .help(suggestion.reason)
        .accessibilityHidden(true)
      if starting {
        Text("Starting chat…").font(.app(13)).padding(.trailing, 12).layoutPriority(1)
      } else {
        Button(action: dismiss) {
          Image(systemName: "xmark").font(.system(size: 10, weight: .medium))
        }
        .buttonStyle(.icon(size: 28))
        .disabled(disabled)
        .opacity(hovering && !disabled ? 1 : 0)
        .help("Dismiss")
        .accessibilityLabel("Dismiss: " + suggestion.title)
      }
    }
    .font(.app(14))
    .frame(height: 32)
    .foregroundStyle((lit ? palette.foreground : palette.mutedForeground).color)
    .background(lit ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
    .opacity(disabled && !starting ? 0.5 : 1)
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
  }

  @ViewBuilder
  private var request: some View {
    let request = suggestion.request
    let gitlab = request.provider == "gitlab"
    let number = (gitlab ? "!" : "#") + String(request.number)
    let label = Text((named ? suggestion.repo + " " : "") + number)
      .font(.app(13)).lineLimit(1).opacity(0.7).padding(.horizontal, 4)
    if let url = URL(string: request.url), url.scheme == "https" || url.scheme == "http" {
      Link(destination: url) { label.frame(maxHeight: .infinity).contentShape(Rectangle()) }
        .buttonStyle(.plain)
        .help(request.title)
        .accessibilityLabel("\(gitlab ? "Merge" : "Pull") request \(number): \(request.title)")
    } else {
      label
    }
  }
}

/// The suggestions of the new chat's project, in the room there is under the page's column.
struct NewChatSuggestions: View {
  let room: CGFloat
  @Environment(AppModel.self) private var model

  var body: some View {
    if room > 60, model.catalog?.projectsAvailable == true, model.catalog?.projectSuggestions == true,
      let project = model.draftProject
    {
      ScrollView {
        SuggestionsView(project: project).padding(.top, 16).padding(.bottom, 32)
      }
      .scrollBounceBehavior(.basedOnSize)
      .frame(height: room)
      .id(project.id)
    }
  }
}
