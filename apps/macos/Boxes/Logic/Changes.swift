import Foundation

// What the Changes tab shows, worked out from the files the API lists. Follows the web app's
// `lib/changes.ts`.

struct DiffLine: Equatable {
  enum Kind: Equatable {
    case hunk
    case context
    case added
    case removed
    case note
  }

  var kind: Kind
  var old: Int?
  var new: Int?
  var text: String
}

enum FileTree {
  indirect enum Node: Identifiable {
    /// `name` joins folders that hold nothing but one folder: `src/lib`.
    case folder(path: String, name: String, children: [Node])
    case file(name: String, file: ChangedFile)

    var id: String {
      switch self {
      case .folder(let path, _, _): "folder:" + path
      case .file(_, let file): "file:" + file.path
      }
    }

    fileprivate var name: String {
      switch self {
      case .folder(_, let name, _): name
      case .file(let name, _): name
      }
    }

    fileprivate var isFolder: Bool {
      if case .folder = self { true } else { false }
    }
  }

  private final class Folder {
    let path: String
    let name: String
    var folders: [Folder] = []
    var files: [(String, ChangedFile)] = []

    init(path: String, name: String) {
      self.path = path
      self.name = name
    }
  }

  /// The files in their folders, folders first.
  static func build(_ files: [ChangedFile]) -> [Node] {
    let root = Folder(path: "", name: "")
    var known: [String: Folder] = [:]
    for file in files {
      var parts = file.path.split(separator: "/").map(String.init)
      let name = parts.popLast() ?? file.path
      var parent = root
      var path = ""
      for part in parts {
        path = path.isEmpty ? part : path + "/" + part
        if let folder = known[path] {
          parent = folder
        } else {
          let folder = Folder(path: path, name: part)
          known[path] = folder
          parent.folders.append(folder)
          parent = folder
        }
      }
      parent.files.append((name, file))
    }
    return nodes(of: root)
  }

  private static func nodes(of folder: Folder) -> [Node] {
    let folders = folder.folders.map { child -> Node in
      var shown = child
      var name = child.name
      while shown.files.isEmpty, shown.folders.count == 1 {
        shown = shown.folders[0]
        name += "/" + shown.name
      }
      return .folder(path: shown.path, name: name, children: nodes(of: shown))
    }
    let files = folder.files.map { Node.file(name: $0.0, file: $0.1) }
    return (folders + files).sorted { a, b in
      if a.isFolder != b.isFolder { return a.isFolder }
      return a.name.compare(b.name, options: [.numeric, .caseInsensitive]) == .orderedAscending
    }
  }

  /// The files from top to bottom of the tree, so that the diffs follow the same order.
  static func inOrder(_ nodes: [Node]) -> [ChangedFile] {
    nodes.flatMap { node -> [ChangedFile] in
      switch node {
      case .file(_, let file): [file]
      case .folder(_, _, let children): inOrder(children)
      }
    }
  }
}

enum Diff {
  static func counts(_ files: [ChangedFile]) -> ChangeCounts {
    ChangeCounts(
      files: files.count,
      additions: files.reduce(0) { $0 + $1.additions },
      deletions: files.reduce(0) { $0 + $1.deletions })
  }

  private static let hunk = try? NSRegularExpression(
    pattern: #"^@@ -(\d+)\S* \+(\d+)\S* @@ ?(.*)$"#)

  /// The lines of a file's hunks, numbered on both sides.
  static func lines(_ diff: String) -> [DiffLine] {
    guard !diff.isEmpty else { return [] }
    var before = 0
    var after = 0
    // Not `split`: to Swift a Windows line ending is one character, which it would not find.
    return diff.components(separatedBy: "\n").map { raw in
      var text = String(raw.dropFirst())
      if text.hasSuffix("\r") { text.removeLast() }
      switch raw.first {
      case "@":
        let line = String(raw)
        var heading = ""
        if let match = hunk?.firstMatch(
          in: line, range: NSRange(line.startIndex..., in: line))
        {
          func group(_ index: Int) -> String {
            Range(match.range(at: index), in: line).map { String(line[$0]) } ?? ""
          }
          before = Int(group(1)) ?? 0
          after = Int(group(2)) ?? 0
          heading = group(3)
        } else {
          before = 0
          after = 0
        }
        return DiffLine(kind: .hunk, text: heading)
      case "+":
        after += 1
        return DiffLine(kind: .added, new: after - 1, text: text)
      case "-":
        before += 1
        return DiffLine(kind: .removed, old: before - 1, text: text)
      case "\\":
        return DiffLine(
          kind: .note, text: text.trimmingCharacters(in: .whitespaces))
      default:
        before += 1
        after += 1
        return DiffLine(kind: .context, old: before - 1, new: after - 1, text: text)
      }
    }
  }
}
