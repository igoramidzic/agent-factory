import Foundation

/// What of a diagram is drawn: a folded group is one box that stands for all of its parts.
/// Follows the web app's `lib/diagram-fold.ts`.
struct DrawnDiagram: Equatable, Sendable {
  /// Its groups are those that are open.
  let diagram: Diagram
  /// The box each part is in: its own, or that of its folded group.
  private let boxes: [String: String]

  init(_ whole: Diagram, folded: Set<String>) {
    var boxes: [String: String] = [:]
    var parts: [Diagram.Part] = []
    var places: [String: Int] = [:]
    for part in whole.parts {
      guard let group = whole.groups.first(where: { $0.id == part.group && folded.contains($0.id) })
      else {
        boxes[part.id] = part.id
        parts.append(part)
        continue
      }
      // No part can have an ID with a space in it.
      let id = "group " + group.id
      boxes[part.id] = id
      let place = places[id] ?? parts.count
      if place == parts.count {
        places[id] = place
        parts.append(
          Diagram.Part(
            id: id, label: group.label, kind: .module, folded: .init(group: group.id, parts: 0)))
      }
      parts[place].folded?.parts += 1
      // Where people or clients are in it, requests start there. The picture is the group's own.
      if part.kind == .person || part.kind == .client { parts[place].kind = part.kind }
    }

    // Links that now run between the same two boxes are one, called what they have in common.
    var links: [Diagram.Link] = []
    for link in whole.links {
      guard let from = boxes[link.from], let to = boxes[link.to], from != to else { continue }
      if let same = links.firstIndex(where: { $0.from == from && $0.to == to }) {
        if links[same].label != link.label { links[same].label = nil }
        if link.async != true { links[same].async = nil }
      } else {
        links.append(Diagram.Link(from: from, to: to, label: link.label, async: link.async))
      }
    }
    self.boxes = boxes
    diagram = Diagram(
      groups: whole.groups.filter { !folded.contains($0.id) }, parts: parts, links: links)
  }

  /// A step between the boxes that are drawn. Between parts of one folded group, it is work
  /// inside.
  func step(_ step: Diagram.Step) -> Diagram.Step {
    let from = boxes[step.from] ?? step.from
    let to = step.to.map { boxes[$0] ?? $0 }
    return Diagram.Step(from: from, to: to == from ? nil : to, say: step.say, sends: step.sends)
  }
}

extension Diagram {
  /// The groups that have parts, which are the ones to fold.
  var foldable: Set<String> {
    Set(groups.map(\.id)).intersection(parts.compactMap(\.group))
  }
}
