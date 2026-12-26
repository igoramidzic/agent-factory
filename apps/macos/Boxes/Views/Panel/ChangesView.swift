import SwiftUI

/// The files a chat has changed, and how, in one of its repositories. Updates in place while the
/// agent works. Follows the web app's `changes-panel.tsx`.
struct ChangesView: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  /// The diffs have the whole panel until someone asks for the files beside them.
  @State private var showTree = false

  var body: some View {
    let other = chat.changes.shownOther
    let shown = chat.changes.shown
    let changes = shown.full
    // Everything edited so far, including what has been published or is still being written.
    let files = changes.map { $0.draft?.allChanges ?? $0.files }
    VStack(alignment: .leading, spacing: 0) {
      header(changes, counts: files.map(Diff.counts))
      if shown.error == nil, chat.changes.repositories.count > 1 { repositories }
      if let draft = changes?.draft {
        DraftControls(chat: chat, draft: draft, repository: other?.repository)
          .id(other?.repository)
      }
      if files?.isEmpty == true {
        Text("No changes.")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(16)
      }
      if let error = shown.error {
        Problems(error) { chat.changes.reload() }
          .padding(12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .overlay { Rectangle().strokeBorder(palette.negative.color.opacity(0.4), lineWidth: 1) }
          .padding(16)
      }
      if let changes, let files, !files.isEmpty {
        ChangedFiles(
          chat: chat, files: files, showTree: showTree,
          place: Place(home: model.home(of: other?.repository, in: chat), changes: changes)
        )
        .id(other?.repository)
      } else if changes == nil && shown.error == nil {
        Text("Loading changes…")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 40)
      }
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }

  /// Its tab already says what this is.
  private func header(_ changes: ChangesResponse?, counts: ChangeCounts?) -> some View {
    HStack(spacing: 8) {
      if let changes { Against(changes: changes) }
      Spacer(minLength: 0)
      if let counts, counts.files > 0 {
        LineCounts(additions: counts.additions, deletions: counts.deletions)
      }
      Button {
        showTree.toggle()
      } label: {
        Image(systemName: "list.bullet.indent").font(.system(size: 13))
      }
      .buttonStyle(.icon(size: 28))
      .background(showTree ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
      .help(showTree ? "Hide file explorer" : "Show file explorer")
      .accessibilityLabel("File explorer")
      .accessibilityAddTraits(showTree ? .isSelected : [])
    }
    .padding(.leading, 16)
    .padding(.trailing, 8)
    .padding(.vertical, 6)
    .frame(minHeight: 40)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }

  /// One button for each repository the chat changed.
  private var repositories: some View {
    let chosen = chat.panel.repository
    return ScrollView(.horizontal) {
      HStack(spacing: 4) {
        ForEach(chat.changes.repositories, id: \.ref) { entry in
          let pressed = chosen.map { $0 == entry.ref } ?? entry.working
          Button {
            chat.panel.aim(at: nil)
            chat.panel.repository = entry.ref
          } label: {
            HStack(spacing: 6) {
              Text(entry.repo)
                .font(.app(13))
                .foregroundStyle((pressed ? palette.foreground : palette.mutedForeground).color)
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: 192)
                .fixedSize()
              if entry.files > 0 {
                LineCounts(additions: entry.additions, deletions: entry.deletions)
              }
            }
          }
          .buttonStyle(.app(.ghost, height: 28, padding: 8, fontSize: 13))
          .background(pressed ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
          .help(entry.slug + (entry.working ? " · Working here now" : ""))
          .accessibilityAddTraits(pressed ? .isSelected : [])
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 4)
    }
    .scrollIndicators(.never)
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Repository")
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }
}

/// What the changes are measured against, then where they are: `main → boxes/fix`.
private struct Against: View {
  let changes: ChangesResponse
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 6) {
      if let published = changes.draft?.published {
        mark("arrow.triangle.branch")
        if published.target != published.branch {
          name(published.target)
          mark("arrow.right")
        }
        name(published.branch, strong: true)
      } else if let base = changes.baseBranch {
        mark("arrow.triangle.branch")
        name(base)
        if let sha = changes.baseSha {
          Text("@ " + sha.prefix(7)).font(.mono(12)).fixedSize().help(sha)
        }
        mark("arrow.right").accessibilityLabel("to")
        if let branch = changes.branch {
          name(branch, strong: true)
        } else {
          Text("Not pushed yet").font(.app(13)).foregroundStyle(palette.foreground.color)
        }
      }
    }
    .lineLimit(1)
    .foregroundStyle(palette.mutedForeground.color)
  }

  private func mark(_ icon: String) -> some View { Image(systemName: icon).font(.system(size: 11)) }

  private func name(_ branch: String, strong: Bool = false) -> some View {
    Text(branch)
      .font(.mono(12))
      .foregroundStyle((strong ? palette.foreground : palette.mutedForeground).color)
      .truncationMode(.middle)
      .help(branch)
  }
}

/// Where the files of one repository can be opened on its code host.
private struct Place {
  var home: String?
  var published: String?
  var base: String?

  init(home: String?, changes: ChangesResponse) {
    self.home = home
    published = changes.draft?.published?.branch
    base = changes.baseSha
  }

  /// A file is on the branch once that is pushed. Until then, and once it is deleted, only the
  /// version the work started from is there.
  func url(_ file: ChangedFile) -> URL? {
    if let published, file.status != "deleted" {
      return HostLink.file(home, ref: published, path: file.path)
    }
    guard let base, file.status != "added" else { return nil }
    return HostLink.file(home, ref: base, path: file.oldPath ?? file.path)
  }
}

struct LineCounts: View {
  let additions: Int
  let deletions: Int
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 6) {
      if additions > 0 { Text("+\(additions)").foregroundStyle(palette.positive.color) }
      if deletions > 0 { Text("−\(deletions)").foregroundStyle(palette.negative.color) }
    }
    .font(.mono(12))
    .fixedSize()
  }
}

private struct FileStatus: View {
  let status: String
  @Environment(\.palette) private var palette

  var body: some View {
    let (letter, label, color): (String, String, RGB) =
      switch status {
      case "added": ("A", "Added", palette.positive)
      case "deleted": ("D", "Deleted", palette.negative)
      case "renamed": ("R", "Renamed", palette.info)
      default: ("M", "Modified", palette.warning)
      }
    Text(letter)
      .font(.mono(12, .medium))
      .foregroundStyle(color.color)
      .frame(width: 12)
      .help(label)
      .accessibilityLabel(label)
  }
}

/// A file's hunks, read once.
private struct ParsedFile {
  var lines: [DiffLine] = []
  /// How wide the longest line draws.
  var widest: CGFloat = 0

  init(_ file: ChangedFile) {
    guard let diff = file.diff, !diff.isEmpty else { return }
    var lines = Diff.lines(diff)
    // An empty first hunk header has nothing to separate.
    if let first = lines.first, first.kind == .hunk, first.text.isEmpty { lines.removeFirst() }
    self.lines = lines
    // Measured, not counted: characters outside the font are wider than its own.
    let longest = lines.max { $0.text.utf16.count < $1.text.utf16.count }?.text ?? ""
    widest = ceil(
      (longest.replacingOccurrences(of: "\t", with: "        ") as NSString)
        .size(withAttributes: [.font: Typeface.mono(12)]).width * 1.02)
  }
}

/// Files with more changed lines than this start folded, as do those after the first hundred.
private let foldLines = 500
private let foldAfter = 100

private struct ChangedFiles: View {
  let chat: ChatModel
  let files: [ChangedFile]
  let showTree: Bool
  let place: Place
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var closedFolders: Set<String> = []
  /// What someone folded or unfolded themselves.
  @State private var folds: [String: Bool] = [:]
  @State private var current: String?
  @State private var jump = 0
  @State private var parsed: [String: ParsedFile] = [:]
  @State private var scrollX: CGFloat = 0

  private static let lineHeight: CGFloat = 20
  private static let gutter: CGFloat = 44 + 44 + 16

  private struct Row: Identifiable {
    var node: FileTree.Node
    var depth: Int
    var id: String { node.id }
  }

  var body: some View {
    let tree = FileTree.build(files)
    let ordered = FileTree.inOrder(tree)
    GeometryReader { geometry in
      let width = geometry.size.width
      HStack(spacing: 0) {
        diffs(ordered)
        if showTree {
          Rectangle().fill(palette.input.color).frame(width: 1)
          explorer(tree).frame(width: width >= 672 ? 256 : width >= 512 ? 192 : 144)
        }
      }
    }
    .onChange(of: files, initial: true) {
      parsed = Dictionary(
        files.map { ($0.path, ParsedFile($0)) }, uniquingKeysWith: { $1 })
    }
    .onChange(of: chat.panel.target?.ask, initial: true) {
      if let path = chat.panel.target?.path { go(to: path) }
    }
  }

  /// Unfolds a file and brings it into view.
  private func go(to path: String) {
    current = path
    folds[path] = true
    jump += 1
  }

  /// What a right click on a file offers.
  private func menu(_ file: ChangedFile, at point: CGPoint) {
    var entries: [MenuEntry] = [
      .item("Copy path", icon: "doc.on.doc") { model.copy(file.path, message: "Path copied") }
    ]
    if let url = place.url(file) {
      let provider = HostLogo.provider(of: url.absoluteString)
      entries.append(
        MenuEntry(title: "Open in " + HostLink.name(provider), host: provider) {
          NSWorkspace.shared.open(url)
        })
    }
    model.floating.menu(
      "changes:" + file.path, anchor: CGRect(origin: point, size: .zero), placement: .pointer,
      width: 192, entries: entries)
  }

  private func isOpen(_ file: ChangedFile, at index: Int) -> Bool {
    folds[file.path] ?? (index < foldAfter && file.additions + file.deletions <= foldLines)
  }

  // MARK: Explorer

  private func explorer(_ tree: [FileTree.Node]) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(rows(tree, depth: 0, closed: closedFolders)) { row in
          ExplorerRow(
            node: row.node, depth: row.depth, current: current,
            open: !closedFolders.contains(row.node.id)
          ) {
            switch row.node {
            case .folder:
              if closedFolders.remove(row.node.id) == nil { closedFolders.insert(row.node.id) }
            case .file(_, let file): go(to: file.path)
            }
          }
          .onRightClick { if case .file(_, let file) = row.node { menu(file, at: $0) } }
        }
      }
      .padding(.vertical, 4)
    }
    .frame(maxHeight: .infinity)
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Changed files")
  }

  private func rows(_ nodes: [FileTree.Node], depth: Int, closed: Set<String>) -> [Row] {
    nodes.flatMap { node -> [Row] in
      guard case .folder(_, _, let children) = node, !closed.contains(node.id) else {
        return [Row(node: node, depth: depth)]
      }
      return [Row(node: node, depth: depth)] + rows(children, depth: depth + 1, closed: closed)
    }
  }

  // MARK: Diffs

  private func diffs(_ ordered: [ChangedFile]) -> some View {
    GeometryReader { geometry in
      let viewport = geometry.size.width
      let widest = ordered.enumerated().reduce(CGFloat(0)) { widest, item in
        isOpen(item.element, at: item.offset)
          ? max(widest, parsed[item.element.path]?.widest ?? 0) : widest
      }
      let width = max(viewport, Self.gutter + widest + 24)
      // Rows never wrap: the whole list scrolls sideways, and the file headings stay put.
      ScrollView(.horizontal) {
        ScrollViewReader { proxy in
          ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
              ForEach(Array(ordered.enumerated()), id: \.element.path) { index, file in
                let open = isOpen(file, at: index)
                Section {
                  if open { fileBody(file, width: width) }
                  Rectangle().fill(palette.input.color).frame(width: width, height: 1)
                } header: {
                  FileHeading(file: file, open: open) { folds[file.path] = !open }
                    .onRightClick { menu(file, at: $0) }
                    .frame(width: viewport)
                    .offset(x: scrollX)
                    .frame(width: width, alignment: .leading)
                    .id(file.path)
                }
              }
            }
            .frame(width: width, alignment: .leading)
          }
          // Its scroll bar would sit past the right edge, and where scroll bars are always
          // shown it takes room from rows that are laid out to the full width.
          .scrollIndicators(.never)
          .frame(width: width)
          .onChange(of: jump, initial: true) {
            // Once the rows are there to scroll to.
            guard jump > 0, let current else { return }
            DispatchQueue.main.async { proxy.scrollTo(current, anchor: .top) }
          }
        }
      }
      .onScrollGeometryChange(for: CGFloat.self) { geometry in
        min(
          max(0, geometry.contentOffset.x),
          max(0, geometry.contentSize.width - geometry.containerSize.width))
      } action: { _, offset in
        scrollX = offset
      }
    }
  }

  @ViewBuilder
  private func fileBody(_ file: ChangedFile, width: CGFloat) -> some View {
    let lines = parsed[file.path]?.lines ?? []
    if lines.isEmpty {
      Text(reason(file))
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(12)
        .offset(x: scrollX)
    } else {
      Color.clear.frame(height: 4)
      // Every file's rows share one lazy list, so a row is told apart by its file too.
      ForEach(lines.indices, id: \.self) { index in
        DiffRow(line: lines[index])
          .id(file.path + ":\(index)")
          .frame(width: width, height: Self.lineHeight, alignment: .leading)
          .clipped()
          .background(Self.fill(lines[index].kind, palette), ignoresSafeAreaEdges: [])
      }
      Color.clear.frame(height: 4)
    }
  }

  private static func fill(_ kind: DiffLine.Kind, _ palette: Palette) -> Color {
    switch kind {
    case .added: palette.positive.color.opacity(0.12)
    case .removed: palette.negative.color.opacity(0.12)
    case .hunk: palette.muted.color
    default: .clear
    }
  }

  private func reason(_ file: ChangedFile) -> String {
    if file.binary == true { return "Binary file. There is no text to compare." }
    if file.diff == nil { return "This diff is too long to show here." }
    switch file.status {
    case "renamed": return "Renamed without other changes."
    case "modified": return "Only the file’s permissions changed."
    default: return "Empty file."
    }
  }
}

private struct DiffRow: View {
  let line: DiffLine
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 0) {
      if line.kind == .hunk {
        Text("⋯ " + line.text)
          .foregroundStyle(palette.mutedForeground.color)
          .padding(.horizontal, 12)
      } else {
        number(line.old)
        number(line.new)
        Text(line.kind == .added ? "+" : line.kind == .removed ? "-" : "")
          .frame(width: 16)
          .foregroundStyle(palette.foreground.color)
        Text(line.text)
          .font(line.kind == .note ? .slanted(Typeface.mono(12)) : .mono(12))
          .foregroundStyle(
            (line.kind == .note ? palette.mutedForeground : palette.foreground).color
          )
          .padding(.trailing, 16)
      }
    }
    .font(.mono(12))
    .lineLimit(1)
    .fixedSize()
  }

  private func number(_ value: Int?) -> some View {
    Text(value.map(String.init) ?? "")
      .foregroundStyle(palette.mutedForeground.color.opacity(0.8))
      .frame(width: 36, alignment: .trailing)
      .padding(.trailing, 8)
  }
}

private struct FileHeading: View {
  let file: ChangedFile
  let open: Bool
  let toggle: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: toggle) {
      HStack(spacing: 8) {
        Image(systemName: "chevron.right")
          .font(.system(size: 10, weight: .medium))
          .foregroundStyle(palette.mutedForeground.color)
          .rotationEffect(.degrees(open ? 90 : 0))
          .frame(width: 14)
        FileStatus(status: file.status)
        // Cut at the start: the end of a path is what tells files apart.
        Text(file.path)
          .font(.mono(12))
          .foregroundStyle(palette.foreground.color)
          .lineLimit(1)
          .truncationMode(.head)
        Spacer(minLength: 8)
        if file.additions + file.deletions > 0 {
          LineCounts(additions: file.additions, deletions: file.deletions)
        }
      }
      .padding(.horizontal, 12)
      .frame(height: 34)
      .background((hovering ? palette.muted : palette.card).color, ignoresSafeAreaEdges: [])
      .overlay(alignment: .bottom) { Hairline() }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help(file.oldPath.map { "\($0) → \(file.path)" } ?? file.path)
  }
}

private struct ExplorerRow: View {
  let node: FileTree.Node
  let depth: Int
  let current: String?
  let open: Bool
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 6) {
        switch node {
        case .folder(let path, let name, _):
          Image(systemName: "chevron.right")
            .font(.system(size: 9, weight: .medium))
            .rotationEffect(.degrees(open ? 90 : 0))
            .frame(width: 14)
          Image(systemName: "folder").font(.system(size: 11))
          Text(name).lineLimit(1).truncationMode(.middle).help(path)
          Spacer(minLength: 0)
        case .file(let name, let file):
          Text(name)
            .font(.app(13, file.path == current ? .medium : .regular))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.middle)
            .padding(.leading, 20)
            .help(file.path)
          Spacer(minLength: 4)
          FileStatus(status: file.status)
        }
      }
      .font(.app(13))
      .foregroundStyle(palette.mutedForeground.color)
      .padding(.leading, 8 + CGFloat(depth) * 12)
      .padding(.trailing, 12)
      .frame(height: 26)
      .background(highlighted ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
  }

  private var highlighted: Bool {
    if hovering { return true }
    if case .file(_, let file) = node { return file.path == current }
    return false
  }
}
