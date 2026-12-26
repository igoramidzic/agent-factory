import SwiftUI

// What a turn left behind: documents, changed files, a push, what it remembered. Follows the
// web app's `components/documents.tsx`, `edited-files.tsx`, `publication-step.tsx` and
// `memory-details.tsx`.

/// What a turn wrote. Each opens at the version the turn left it at.
struct DocumentCards: View {
  let documents: [WrittenDocument]
  /// The turn that wrote them is still at work.
  let live: Bool

  var body: some View {
    VStack(spacing: 8) {
      ForEach(documents) { DocumentCard(document: $0.ref, live: live) }
    }
    .frame(maxWidth: 448, alignment: .leading)
  }
}

private struct DocumentCard: View {
  let document: DocumentRef
  let live: Bool
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button {
      model.openDocument(document.id, version: document.version)
    } label: {
      HStack(spacing: 12) {
        Image(systemName: document.icon)
          .font(.system(size: 14))
          .foregroundStyle(palette.mutedForeground.color)
          .frame(width: 16)
        VStack(alignment: .leading, spacing: 2) {
          Text(document.title)
            .font(.app(14, .medium))
            .foregroundStyle(palette.foreground.color)
          HStack(spacing: 0) {
            Text(document.name + (document.version > 1 ? " · Version \(document.version)" : ""))
              .truncationMode(.middle)
            if document.pending != nil {
              Text(" · ")
              Text(live ? "Writing" : "Unfinished").shimmer(live).fixedSize()
            }
          }
          .font(.app(12))
          .foregroundStyle(palette.mutedForeground.color)
        }
        .lineLimit(1)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(hovering ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
      .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help("Open document")
  }
}

/// The files a conversation changed, under the answer that did. Each opens its diff.
struct EditedFiles: View {
  let edited: ChatChanges.Edited
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var all = false

  /// This many are listed at first. One more than that is listed too, not hidden.
  private static let most = 3

  var body: some View {
    let ordered = FileTree.inOrder(FileTree.build(edited.files))
    let listed = all || ordered.count <= Self.most + 1 ? ordered : Array(ordered.prefix(Self.most))
    let counts = Diff.counts(edited.files)
    let title =
      "Changed " + Format.count(edited.files.count, "file") + (edited.name.map { " in " + $0 } ?? "")
    VStack(alignment: .leading, spacing: 0) {
      EditedRow {
        model.openChanges(edited.repository)
      } label: {
        Text(title).font(.app(13, .medium)).foregroundStyle(palette.foreground.color).lineLimit(1)
        LineCounts(additions: counts.additions, deletions: counts.deletions)
        Spacer(minLength: 8)
        Text("View changes").fixedSize()
      }
      .padding(.vertical, 4)
      Hairline()
      VStack(alignment: .leading, spacing: 0) {
        ForEach(listed) { file in
          let slash = file.path.lastIndex(of: "/")
          EditedRow {
            model.openChanges(edited.repository, path: file.path)
          } label: {
            Image(systemName: "doc").font(.system(size: 12)).frame(width: 14)
            Text(slash.map { String(file.path[file.path.index(after: $0)...]) } ?? file.path)
              .foregroundStyle(palette.foreground.color)
              .lineLimit(1)
              .layoutPriority(1)
            Text(slash.map { String(file.path[..<$0]) } ?? "")
              .lineLimit(1)
              .truncationMode(.middle)
            Spacer(minLength: 0)
            if file.status == "deleted" { Text("Deleted").fixedSize() }
            LineCounts(additions: file.additions, deletions: file.deletions)
          }
          .help(file.oldPath.map { "\($0) → \(file.path)" } ?? file.path)
        }
        if listed.count < ordered.count {
          EditedRow {
            withAnimation(.quick) { all = true }
          } label: {
            Text("Show \(ordered.count - listed.count) more")
            Spacer(minLength: 0)
          }
        }
      }
      .padding(.vertical, 4)
    }
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(title)
  }
}

private struct EditedRow<Label: View>: View {
  let action: () -> Void
  @ViewBuilder let label: () -> Label
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) { label() }
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.horizontal, 12)
        .frame(height: 30)
        .background(hovering ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
  }
}

/// How far a push is. Once it is through, a button to the request it opened.
struct PublicationStep: View {
  let receipt: Publication
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  private static let phases = [
    "preparing": "Preparing publication…", "ready": "Ready for your confirmation",
    "queued": "Waiting to publish…", "pushing": "Pushing the commit…",
    "pushed": "Branch pushed. Checking the request…", "creating": "Creating the request…",
    "finishing": "Finishing the request…", "reconciling": "Checking the remote…",
    "uncertain": "Remote result unknown", "missing": "Branch pushed",
    "blocked": "Publication blocked", "stopped": "Publication stopped", "published": "Published",
  ]

  private static let active = [
    "pull-request": "Creating PR…", "merge-request": "Creating MR…", "push": "Pushing branch…",
    "commit": "Pushing commit…",
  ]

  var body: some View {
    if receipt.phase == "published", let link = receipt.link {
      let gitlab =
        receipt.operation == "merge-request" || link.url.contains("/-/merge_requests/")
      Button {
        model.openRequest(link)
      } label: {
        HStack(spacing: 8) {
          Image(systemName: "arrow.triangle.pull").font(.system(size: 12))
          Text((gitlab ? "MR !" : "PR #") + String(link.number))
          Rectangle().fill(palette.input.color).frame(width: 1, height: 16).padding(.leading, 4)
          Text("Open in panel")
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color)
          Image(systemName: "arrow.right")
            .font(.system(size: 11))
            .foregroundStyle(palette.mutedForeground.color)
        }
      }
      .buttonStyle(.app(.outline, height: 28, fontSize: 13))
    } else if receipt.isWorking {
      HStack(spacing: 8) {
        Spinner()
        Text(receipt.operation.flatMap { Self.active[$0] } ?? "Publishing…").shimmer()
      }
      .font(.app(14))
      .foregroundStyle(palette.mutedForeground.color)
    } else {
      // Without a request to link to, the branch says where the work went.
      Text(
        receipt.phase == "published" && receipt.operation == "push"
          ? "Pushed to \(receipt.branch)" : Self.phases[receipt.phase] ?? receipt.phase
      )
      .font(.app(13))
      .foregroundStyle(palette.mutedForeground.color)
    }
  }
}

/// What a reply changed in memory. The chat keeps no copy of the texts, so these are the
/// memories as they are now, and one forgotten since is not shown.
struct MemoryDetails: View {
  let update: MemoryUpdate
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let all = model.library.memories?.memories
    let saved = (all ?? []).filter { update.saved.contains($0.id) }
    let gone = all == nil ? 0 : update.saved.count - saved.count
    VStack(alignment: .leading, spacing: 8) {
      ForEach(saved) { memory in
        Text(memory.text)
          .foregroundStyle(palette.foreground.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      if all == nil && !update.saved.isEmpty {
        Text(model.library.memoriesError ?? "Loading memories…")
      }
      if gone > 0 {
        Text(
          Format.count(gone, "memory", "memories")
            + " from this reply \(gone == 1 ? "is" : "are") no longer saved.")
      }
      if update.forgotten > 0 {
        Text("Forgot " + Format.count(update.forgotten, "memory", "memories") + ".")
      }
      Button("Manage memories") { model.openSettings(.memory) }
        .buttonStyle(.plain)
        .underline()
    }
    .font(.app(13))
    .foregroundStyle(palette.mutedForeground.color)
    .task { if model.library.memories == nil { await model.library.loadMemories() } }
  }
}
