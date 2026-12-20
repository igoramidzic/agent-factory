import SwiftUI

/// The files a chat has changed, and how. Follows the web app's `changes-panel.tsx`.
struct ChangesView: View {
  let chat: ChatModel
  @Environment(\.palette) private var palette
  @State private var showTree = true

  var body: some View {
    let changes = chat.changes
    VStack(alignment: .leading, spacing: 0) {
      header(changes)
      if let changes, changes.files.isEmpty {
        Text("No unpublished changes in this view.")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(16)
      }
      if let error = chat.changesError {
        Label(error, systemImage: "exclamationmark.circle")
          .font(.app(13))
          .foregroundStyle(palette.negative.color)
          .padding(12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .overlay { Rectangle().strokeBorder(palette.negative.color.opacity(0.4), lineWidth: 1) }
          .padding(16)
      }
      if let changes, !changes.files.isEmpty {
        ChangedFiles(files: changes.files, showTree: showTree)
      } else if changes == nil && chat.changesError == nil {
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
    .task(id: chat.task?.updatedAt) { await chat.loadChanges() }
  }

  private func header(_ changes: ChangesResponse?) -> some View {
    let counts = changes.map { Diff.counts($0.files) }
    return VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Image(systemName: PanelTool.changes.icon)
          .font(.system(size: 13))
          .foregroundStyle(palette.mutedForeground.color)
        Text("Changes").font(.app(15, .semibold)).foregroundStyle(palette.foreground.color)
        if let counts, counts.files > 0 {
          Text(Format.count(counts.files, "file"))
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .lineLimit(1)
          LineCounts(additions: counts.additions, deletions: counts.deletions)
        }
        Spacer(minLength: 8)
        Button {
          showTree.toggle()
        } label: {
          Image(systemName: "list.bullet.indent").font(.system(size: 13))
        }
        .buttonStyle(.icon(size: 28))
        .background(showTree ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
        .help(showTree ? "Hide file explorer" : "Show file explorer")
        .accessibilityLabel("File explorer")
      }
      .frame(minHeight: 28)
      if let changes, let base = changes.baseBranch {
        HStack(spacing: 6) {
          Image(systemName: "arrow.triangle.branch").font(.system(size: 11))
          if let branch = changes.branch {
            Text(branch).font(.mono(12)).lineLimit(1).truncationMode(.middle).help(branch)
          } else {
            Text("Not pushed yet").lineLimit(1)
          }
          Text("compared with").fixedSize()
          Text(base)
            .font(.mono(12))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.middle)
            .help(base)
          if let sha = changes.baseSha {
            Text("@ " + sha.prefix(7)).font(.mono(12)).fixedSize().help(sha)
          }
        }
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 10)
    .padding(.bottom, 8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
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
  let files: [ChangedFile]
  let showTree: Bool
  @Environment(\.palette) private var palette
  @State private var filter = ""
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
    let needle = filter.trimmingCharacters(in: .whitespaces).lowercased()
    let tree = FileTree.build(
      needle.isEmpty ? files : files.filter { $0.path.lowercased().contains(needle) })
    let ordered = FileTree.inOrder(tree)
    GeometryReader { geometry in
      if geometry.size.width >= 672 {
        HStack(spacing: 0) {
          diffs(ordered, needle: needle)
          if showTree {
            Rectangle().fill(palette.input.color).frame(width: 1)
            explorer(tree, searching: !needle.isEmpty).frame(width: 256)
          }
        }
      } else {
        VStack(spacing: 0) {
          if showTree {
            explorer(tree, searching: !needle.isEmpty)
              .frame(maxHeight: geometry.size.height * 0.35)
              .fixedSize(horizontal: false, vertical: true)
            Rectangle().fill(palette.input.color).frame(height: 1)
          }
          diffs(ordered, needle: needle)
        }
      }
    }
    .onChange(of: files, initial: true) {
      parsed = Dictionary(uniqueKeysWithValues: files.map { ($0.path, ParsedFile($0)) })
    }
  }

  private func isOpen(_ file: ChangedFile, at index: Int) -> Bool {
    folds[file.path] ?? (index < foldAfter && file.additions + file.deletions <= foldLines)
  }

  // MARK: Explorer

  private func explorer(_ tree: [FileTree.Node], searching: Bool) -> some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass")
          .font(.system(size: 11))
          .foregroundStyle(palette.mutedForeground.color)
        TextField("Filter files…", text: $filter)
          .textFieldStyle(.plain)
          .font(.app(13))
          .foregroundStyle(palette.foreground.color)
      }
      .padding(.horizontal, 12)
      .frame(height: 34)
      .overlay(alignment: .bottom) { Hairline() }
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          // A search looks inside folders that are closed.
          ForEach(rows(tree, depth: 0, closed: searching ? [] : closedFolders)) { row in
            ExplorerRow(
              node: row.node, depth: row.depth, current: current,
              open: searching || !closedFolders.contains(row.node.id)
            ) {
              switch row.node {
              case .folder:
                if closedFolders.contains(row.node.id) {
                  closedFolders.remove(row.node.id)
                } else {
                  closedFolders.insert(row.node.id)
                }
              case .file(_, let file):
                current = file.path
                folds[file.path] = true
                jump += 1
              }
            }
          }
        }
        .padding(.vertical, 4)
      }
    }
    .background(palette.card.color, ignoresSafeAreaEdges: [])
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

  private func diffs(_ ordered: [ChangedFile], needle: String) -> some View {
    GeometryReader { geometry in
      let viewport = geometry.size.width
      let widest = ordered.enumerated().reduce(CGFloat(0)) { widest, item in
        isOpen(item.element, at: item.offset)
          ? max(widest, parsed[item.element.path]?.widest ?? 0) : widest
      }
      let width = max(viewport, Self.gutter + widest + 24)
      if ordered.isEmpty {
        Text("No changed files match “\(needle)”.")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 24)
      } else {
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
            .onChange(of: jump) {
              if let current { proxy.scrollTo(current, anchor: .top) }
            }
          }
        }
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
          min(max(0, geometry.contentOffset.x), max(0, geometry.contentSize.width - geometry.containerSize.width))
        } action: { _, offset in
          scrollX = offset
        }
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
          .italic(line.kind == .note)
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
