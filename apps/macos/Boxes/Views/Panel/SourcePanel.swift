import SwiftUI

/// The file an answer or a diagram rests on, with the lines it cites marked. Follows the web app's
/// `source-preview.tsx`.
struct SourcePanel: View {
  let chat: ChatModel
  let place: SourcePlace
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var lines: [String]?
  @State private var failed = false
  @State private var attempt = 0
  /// The passage that was gone to. At first it is the one that was asked for.
  @State private var chosen: Int?

  var body: some View {
    let passages = chat.passages(of: place)
    let asked =
      passages.firstIndex { $0.contains(place.citation.startLine) } ?? 0
    let current = min(chosen ?? asked, max(0, passages.count - 1))
    let link = chat.hostLink(to: place.citation, in: model)
    VStack(spacing: 0) {
      if lines != nil, passages.count > 1 || link != nil {
        toolbar(passages, current, link)
      }
      Group {
        if let lines {
          ReadingText(
            content: .init(
              text: lines.joined(separator: "\n"), size: 12, lineHeight: 20,
              inset: NSSize(width: 0, height: 12), passages: passages, current: current,
              palette: palette)
          )
          .padding(.trailing, 12)
          .accessibilityLabel(place.citation.source)
        } else if failed {
          VStack(alignment: .leading, spacing: 8) {
            Text("This source is unavailable.")
              .font(.app(13))
              .foregroundStyle(palette.foreground.color)
            Button("Retry") { attempt += 1 }
              .buttonStyle(.app(.outline, height: 28, padding: 10, fontSize: 13))
          }
          .padding(16)
        } else {
          Text("Loading source…")
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(16)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
    .task(id: attempt) { await load() }
  }

  private func load() async {
    guard let client = chat.client else { return }
    failed = false
    do {
      lines = try await client.source(chat.id, seq: place.seq, index: place.index)
    } catch {
      if !Task.isCancelled { failed = true }
    }
  }

  private func toolbar(_ passages: [ClosedRange<Int>], _ current: Int, _ link: URL?) -> some View {
    HStack(spacing: 4) {
      Spacer(minLength: 0)
      if passages.count > 1 {
        Text("Passage \(current + 1) of \(passages.count)")
          .font(.app(12))
          .foregroundStyle(palette.mutedForeground.color)
          .accessibilityAddTraits(.updatesFrequently)
        step("arrow.up", "Previous passage", to: (current + passages.count - 1) % passages.count)
        step("arrow.down", "Next passage", to: (current + 1) % passages.count)
      }
      if let link {
        HostButton(
          help: "Open in " + HostLink.name(HostLogo.provider(of: link.absoluteString)), url: link)
      }
    }
    .padding(.horizontal, 8)
    .frame(height: 36)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.border.color).frame(height: 1) }
  }

  private func step(_ icon: String, _ label: String, to passage: Int) -> some View {
    Button {
      chosen = passage
    } label: {
      Image(symbol: icon)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(palette.mutedForeground.color)
    }
    .buttonStyle(.icon(size: 24))
    .help(label)
    .accessibilityLabel(label)
  }
}

extension FileCitation {
  /// The file with its repository, as its tab names it: "team/app · Draft · src/format.ts".
  var source: String {
    [repository, draftRevision.map { _ in "Draft" }, path].compactMap { $0 }
      .joined(separator: " · ")
  }

  /// Another citation of the same file, as it was at the same moment.
  func sameFile(as other: FileCitation) -> Bool {
    repository == other.repository && path == other.path && sha == other.sha
      && draftRevision == other.draftRevision
  }

  /// Lines that touch or overlap are one passage.
  static func passages(_ citations: [FileCitation]) -> [ClosedRange<Int>] {
    var merged: [ClosedRange<Int>] = []
    for citation in citations.sorted(by: { $0.startLine < $1.startLine })
    where citation.startLine > 0 && citation.endLine >= citation.startLine {
      if let last = merged.last, citation.startLine <= last.upperBound + 1 {
        merged[merged.count - 1] = last.lowerBound...max(last.upperBound, citation.endLine)
      } else {
        merged.append(citation.startLine...citation.endLine)
      }
    }
    return merged
  }
}

extension ChatModel {
  /// Every passage of a source's file that its answer cites.
  fileprivate func passages(of place: SourcePlace) -> [ClosedRange<Int>] {
    if place.whole { return [] }
    for item in items {
      if case .message(let message) = item.kind, let answer = message.completion,
        answer.seq == place.seq
      {
        return FileCitation.passages(answer.citations.filter { $0.sameFile(as: place.citation) })
      }
    }
    return FileCitation.passages([place.citation])
  }

  /// A draft's files are on no host yet.
  fileprivate func hostLink(to citation: FileCitation, in app: AppModel) -> URL? {
    guard citation.draftRevision == nil else { return nil }
    var home: String?
    if let found = citation.discovery {
      home =
        found.ref.flatMap { app.home(of: $0, in: self) }
        ?? (found.provider == "github" ? "https://github.com/" + found.slug : nil)
    } else if let name = citation.repository {
      let parts = name.split(separator: "/", maxSplits: 1).map(String.init)
      if parts.count == 2 {
        home = app.home(of: RepoRef(tla: parts[0], repo: parts[1]), in: self)
      }
    } else {
      home = task?.repositoryURL?.absoluteString
    }
    return HostLink.file(
      home, ref: citation.sha, path: citation.path,
      lines: citation.endLine >= citation.startLine ? citation.startLine...citation.endLine : nil)
  }
}
