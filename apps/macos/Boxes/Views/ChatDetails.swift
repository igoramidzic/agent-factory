import SwiftUI

/// What there is to know about a chat beyond its name: where it works, on what, and for whom.
/// Each line is an icon and a value, with what it is as the tooltip.
struct ChatFacts: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  private static func branch(_ task: TaskDto) -> String? {
    guard let result = task.result, result.kind == "branch" || result.kind == "pull_request"
    else { return nil }
    return result.branch
  }

  /// How much the chat has changed, from its latest save or from the files once read.
  static func counts(_ chat: ChatModel) -> ChangeCounts? {
    chat.activity.changes ?? chat.changes.map { Diff.counts($0.files) }
  }

  /// Whether a chat has anything to list in its details.
  static func has(_ chat: ChatModel) -> Bool {
    guard let task = chat.task else { return false }
    return task.target != nil || branch(task) != nil || !task.isMine
      || (counts(chat)?.files ?? 0) > 0
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let task = chat.task {
        if let environment = task.environment {
          fact("shippingbox", "Environment") {
            VStack(alignment: .leading, spacing: 1) {
              Text("\(environment.name) · v\(environment.version)")
              Text(
                "\(environment.profileLabel) · \(Format.count(environment.repositories.count, "repository", "repositories"))"
              )
              .font(.app(11))
            }
          }
        }
        if let target = task.target {
          fact("folder", "Repository") {
            if let url = task.repositoryURL {
              Link(destination: url) {
                HStack(spacing: 4) {
                  Text(target).underline().lineLimit(1).truncationMode(.middle)
                  Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .medium))
                }
              }
              .buttonStyle(.plain)
              .help("Open \(target)")
            } else {
              Text(target).lineLimit(1).truncationMode(.middle)
            }
          }
        }
        if let branch = Self.branch(task) {
          fact("arrow.triangle.branch", "Branch") {
            Text(branch).font(.mono(12)).textSelection(.enabled)
            Button {
              model.copy(branch, message: "Branch copied")
            } label: {
              Image(systemName: "doc.on.doc").font(.system(size: 10))
            }
            .buttonStyle(.icon(size: 22))
            .help("Copy branch")
            .accessibilityLabel("Copy branch")
          }
        }
        if !task.isMine {
          fact("person", "Asked by") {
            Text(task.requester?.displayName ?? "someone else").lineLimit(1)
          }
        }
        if let counts = Self.counts(chat), counts.files > 0 {
          Button {
            model.floating.dismiss()
            model.openPanel(.changes)
          } label: {
            HStack(spacing: 10) {
              Image(systemName: PanelTool.changes.icon).font(.system(size: 13)).frame(width: 16)
              Text("Changes")
              LineCounts(additions: counts.additions, deletions: counts.deletions)
            }
            .frame(height: 32)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .help("Review the chat's code changes")
        }
      }
    }
    .font(.app(13))
    .foregroundStyle(palette.mutedForeground.color)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func fact(
    _ icon: String, _ label: String, @ViewBuilder value: () -> some View
  ) -> some View {
    HStack(spacing: 10) {
      Image(systemName: icon).font(.system(size: 13)).frame(width: 16)
      HStack(spacing: 4) { value() }
    }
    .frame(minHeight: 32)
    .help(label)
  }
}

/// A chat's details listed beside the conversation: no panel, border or bar, on the thread's
/// own background.
struct DetailsColumn: View {
  let chat: ChatModel
  @Environment(\.palette) private var palette

  var body: some View {
    let content = VStack(alignment: .leading, spacing: 8) {
      Text("Details")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color.opacity(0.8))
      ChatFacts(chat: chat)
    }
    .padding(.horizontal, 20)
    .padding(.top, 20)
    .padding(.bottom, 32)
    ViewThatFits(in: .vertical) {
      content
      ScrollView { content }
    }
    .frame(width: Layout.sidebarWidth)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }
}

/// The same details behind the header's button, where there is no room beside the chat.
struct DetailsPopover: View {
  let chat: ChatModel

  var body: some View {
    ChatFacts(chat: chat)
      .padding(12)
      .frame(width: 320)
  }
}
