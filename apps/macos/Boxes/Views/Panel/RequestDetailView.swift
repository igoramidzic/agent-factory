import SwiftUI

/// One pull or merge request, read in the panel: what its page on the host opens on. The row it
/// was opened from fills the heading while the rest is on its way. Follows the web app's
/// `request-detail.tsx`.
struct RequestDetailView: View {
  let chat: ChatModel
  let number: Int
  let url: String
  let summary: RepositoryRequest?
  let onBack: () -> Void
  @Environment(\.palette) private var palette

  private var words: RequestWords { RequestWords(chat.task?.requestsProvider) }

  var body: some View {
    let detail = chat.panel.requests.details[number] ?? RequestList.Detail()
    let item = detail.value.map(Heading.init) ?? summary.map(Heading.init)
    VStack(spacing: 0) {
      bar(item)
      ScrollView {
        TimelineView(.periodic(from: .now, by: 30)) { context in
          VStack(alignment: .leading, spacing: 0) {
            if let item { heading(item, detail.value, now: context.date) }
            if let full = detail.value {
              sections(full, now: context.date)
            } else if let error = detail.error {
              PanelProblem(message: error) { read(again: true) }
                .padding(12)
                .modifier(TopLine())
            } else {
              SkeletonLines()
                .padding(12)
                .modifier(TopLine())
            }
          }
        }
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("\(words.sign)\(number) \(item?.title ?? "")")
    .onAppear { read() }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification))
    {
      _ in read()
    }
  }

  private func read(again: Bool = false) {
    Task { await chat.panel.requests.read(number, in: chat, again: again) }
  }

  /// What a row and the whole request both say.
  private struct Heading {
    var title: String
    var state: String
    var draft: Bool
    var author: String?
    var source: String
    var target: String
    var created: String
    var labels: [RepositoryRequest.Label]

    init(_ row: RepositoryRequest) {
      title = row.title
      state = row.state
      draft = row.draft
      author = row.author
      source = row.sourceBranch
      target = row.targetBranch
      created = row.createdAt
      labels = row.labels
    }

    init(_ full: RepositoryRequestDetail) {
      title = full.title
      state = full.state
      draft = full.draft
      author = full.author
      source = full.sourceBranch
      target = full.targetBranch
      created = full.createdAt
      labels = full.labels
    }
  }

  private func bar(_ item: Heading?) -> some View {
    HStack(spacing: 4) {
      Button(action: onBack) {
        HStack(spacing: 6) {
          Image(systemName: "arrow.left").font(.system(size: 11, weight: .medium))
          Text(words.many)
        }
      }
      .buttonStyle(.app(.ghost, height: 28, padding: 10, fontSize: 13))
      Spacer(minLength: 0)
      if let url = (chat.panel.requests.details[number]?.value?.url ?? url).webURL {
        HostButton(help: "Open in " + words.host, url: url)
          .accessibilityLabel("Open \(words.sign)\(number) in \(words.host)")
      }
    }
    .padding(.leading, 4)
    .padding(.trailing, 8)
    .frame(height: 40)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }

  private func heading(_ item: Heading, _ full: RepositoryRequestDetail?, now: Date) -> some View {
    let look = RequestLook(state: item.state, draft: item.draft)
    let tone = look.tone.color(palette)
    return VStack(alignment: .leading, spacing: 8) {
      Text(item.title)
        .font(.app(16, .medium))
        .foregroundStyle(palette.foreground.color)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        HStack(spacing: 4) {
          Image(symbol: look.icon).font(.system(size: 11, weight: .medium))
          Text(look.label).font(.app(12, .medium))
        }
        .foregroundStyle(tone)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(tone.opacity(0.1), ignoresSafeAreaEdges: [])
        .fixedSize()
        Text(merging(item, now: now))
          .lineSpacing(3)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let full, let files = full.files {
        (Text("+\(full.additions ?? 0)").foregroundStyle(palette.positive.color)
          + Text(" ") + Text("−\(full.deletions ?? 0)").foregroundStyle(palette.negative.color)
          + Text(
            " · \(Format.count(files, "file")) changed · updated "
              + Format.ago(full.updatedAt, now: now)))
          .monospacedDigit()
      }
      if !item.labels.isEmpty {
        WrappingRow(spacing: 4, lineSpacing: 4) { ForEach(item.labels, id: \.name) { RequestLabelTag(label: $0) } }
      }
    }
    .font(.app(12))
    .foregroundStyle(palette.mutedForeground.color)
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// "#12 · ada wants to merge a into b 2h ago", with the branches set as code.
  private func merging(_ item: Heading, now: Date) -> AttributedString {
    func code(_ name: String) -> AttributedString {
      // Narrow spaces, so that its background reaches past the letters.
      var text = AttributedString("\u{2009}" + name + "\u{2009}")
      text.font = .mono(11)
      text.backgroundColor = palette.muted.color
      return text
    }
    return AttributedString(
      "\(words.sign)\(number) · \(item.author ?? "Someone") \(words.wants) ")
      + code(item.source) + AttributedString(" into ") + code(item.target)
      + AttributedString(" " + Format.ago(item.created, now: now))
  }

  @ViewBuilder
  private func sections(_ full: RepositoryRequestDetail, now: Date) -> some View {
    let description = Requests.commentText(full.description)
    section("Description") {
      if description.isEmpty {
        quiet("No description.")
      } else {
        MarkdownView(text: description, size: 14)
      }
    }
    section(words.runs) { runs(full) }
    section("Approvals") {
      if !full.approvedBy.isEmpty {
        approved("Approved by " + full.approvedBy.joined(separator: ", "))
      } else if full.approved {
        approved("Approved")
      } else {
        quiet("No approvals yet.")
      }
    }
    if !full.commits.isEmpty {
      section(full.commits.count == 1 ? "1 commit" : "Latest commits") {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(full.commits, id: \.sha) { commit in
            HStack(alignment: .firstTextBaseline, spacing: 8) {
              Text(commit.sha.prefix(7))
                .font(.mono(11))
                .foregroundStyle(palette.mutedForeground.color)
              Text(commit.title).lineLimit(1).help(commit.title)
              Spacer(minLength: 0)
              Text(Format.ago(commit.at, now: now))
                .foregroundStyle(palette.mutedForeground.color)
                .fixedSize()
            }
            .font(.app(12))
          }
        }
      }
    }
    section("Activity") {
      if full.notes.isEmpty {
        quiet("No comments yet.")
      } else {
        VStack(alignment: .leading, spacing: 12) {
          ForEach(full.notes.indices, id: \.self) { index in
            let note = full.notes[index]
            VStack(alignment: .leading, spacing: 4) {
              (Text(note.author ?? "Someone")
                .font(.app(12, .medium))
                .foregroundStyle(palette.foreground.color)
                + Text(" commented " + Format.ago(note.at, now: now)))
                .font(.app(12))
                .foregroundStyle(palette.mutedForeground.color)
              MarkdownView(text: Requests.commentText(note.body), size: 14)
            }
          }
        }
      }
    }
  }

  @ViewBuilder
  private func runs(_ full: RepositoryRequestDetail) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if let checks = RequestCheck(full.checks) {
        HStack(spacing: 6) {
          Image(symbol: checks.icon).font(.system(size: 13))
          Text("\(words.runs) \(checks.label)").font(.app(14))
        }
        .foregroundStyle(palette[keyPath: checks.tone].color)
      } else {
        quiet("Nothing has run for the latest commit.")
      }
      if !full.runs.isEmpty {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(full.runs.indices, id: \.self) { index in
            let run = full.runs[index]
            HStack(spacing: 6) {
              if let status = RequestCheck(run.status) {
                Image(symbol: status.icon)
                  .font(.system(size: 12))
                  .foregroundStyle(palette[keyPath: status.tone].color)
                  .frame(width: 14)
                  .help(status.label)
                  .accessibilityHidden(true)
              }
              if let url = run.url?.webURL {
                PanelLink(title: run.name, url: url)
              } else {
                Text(run.name).lineLimit(1)
              }
              Text(RequestCheck(run.status)?.label ?? run.status)
                .foregroundStyle(palette.mutedForeground.color)
                .fixedSize()
            }
            .font(.app(12))
          }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(words.runs + " jobs")
      }
    }
  }

  private func approved(_ text: String) -> some View {
    HStack(spacing: 6) {
      Image(systemName: "checkmark").font(.system(size: 11, weight: .medium))
      Text(text).font(.app(14)).fixedSize(horizontal: false, vertical: true)
    }
    .foregroundStyle(palette.positive.color)
  }

  private func quiet(_ text: String) -> some View {
    Text(text).font(.app(14)).foregroundStyle(palette.mutedForeground.color)
  }

  private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .font(.app(12, .medium))
        .foregroundStyle(palette.mutedForeground.color)
        .accessibilityAddTraits(.isHeader)
      content()
    }
    .foregroundStyle(palette.foreground.color)
    .padding(12)
    .modifier(TopLine())
  }
}

private struct TopLine: ViewModifier {
  @Environment(\.palette) private var palette

  func body(content: Content) -> some View {
    content
      .frame(maxWidth: .infinity, alignment: .leading)
      .overlay(alignment: .top) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }
}
