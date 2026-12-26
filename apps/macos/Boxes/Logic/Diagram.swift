import Foundation

/// A diagram as a chat's agent writes it: what there is and what travels between it, never where
/// it goes on the page. Follows `packages/core/src/diagram-contract.ts`.
struct Diagram: Decodable, Equatable, Sendable {
  /// What a part is, which decides its picture.
  enum Kind: String, Decodable, Sendable {
    case person, client, service, module, database, storage, cache, queue, job, external
  }

  struct Group: Decodable, Equatable, Sendable {
    let id: String
    let label: String
  }

  struct Part: Decodable, Equatable, Identifiable, Sendable {
    /// This box is a group with so many parts in it.
    struct Folded: Equatable, Sendable {
      let group: String
      var parts: Int
    }

    let id: String
    let label: String
    var kind: Kind
    /// The group it stands in.
    var group: String?
    /// What it does, shown once the part is selected.
    var note: String?
    /// Where the code shows it: `path`, `path:12-40`, or `repository//path` for another repository.
    var files: [String]?
    /// Only in a drawing, never in what the agent wrote.
    var folded: Folded?

    private enum CodingKeys: CodingKey { case id, label, kind, group, note, files }
  }

  struct Link: Decodable, Equatable, Sendable {
    let from: String
    let to: String
    var label: String?
    /// Nobody waits for an answer, such as an event or a queued job.
    var async: Bool?
  }

  struct Step: Decodable, Equatable, Sendable {
    let from: String
    /// Left out for work that a part does by itself.
    var to: String?
    /// What happens, in one sentence.
    let say: String
    /// What travels, such as `POST /v1/orders`.
    var sends: String?
  }

  struct Flow: Decodable, Equatable, Sendable {
    let title: String
    let steps: [Step]
  }

  var groups: [Group] = []
  let parts: [Part]
  var links: [Link] = []
  var flows: [Flow] = []

  private enum CodingKeys: CodingKey { case groups, parts, links, flows }

  init(groups: [Group], parts: [Part], links: [Link]) {
    self.groups = groups
    self.parts = parts
    self.links = links
  }

  init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    groups = try values.decodeIfPresent([Group].self, forKey: .groups) ?? []
    parts = try values.decode([Part].self, forKey: .parts)
    links = try values.decodeIfPresent([Link].self, forKey: .links) ?? []
    flows = try values.decodeIfPresent([Flow].self, forKey: .flows) ?? []
  }

  // MARK: Reading

  /// Why a diagram cannot be drawn, in words for the person looking at it.
  struct Problem: Error, Equatable {
    let text: String
  }

  /// The service refuses a diagram with something wrong in it. This is for what gets past an
  /// older one, so that nothing here has to ask whether a part is really there.
  static func read(_ content: String) -> Result<Diagram, Problem> {
    let diagram: Diagram
    do {
      diagram = try JSONDecoder().decode(Diagram.self, from: Data(content.utf8))
    } catch DecodingError.keyNotFound(let key, let context) {
      return .failure(Problem(text: place(context.codingPath + [key]) + "is missing"))
    } catch DecodingError.typeMismatch(_, let context), DecodingError.valueNotFound(_, let context) {
      return .failure(Problem(text: place(context.codingPath) + "is not what belongs there"))
    } catch DecodingError.dataCorrupted(let context) where !context.codingPath.isEmpty {
      return .failure(Problem(text: place(context.codingPath) + "is not what belongs there"))
    } catch {
      return .failure(Problem(text: "It is not valid JSON"))
    }
    return diagram.problem.map { .failure(Problem(text: $0)) } ?? .success(diagram)
  }

  private static func place(_ path: [any CodingKey]) -> String {
    var place = ""
    for key in path {
      if let index = key.intValue {
        place += "[\(index)]"
      } else {
        place += (place.isEmpty ? "" : ".") + key.stringValue
      }
    }
    return place + " "
  }

  private var problem: String? {
    if parts.isEmpty { return "It has no parts" }
    var ids: Set<String> = []
    for part in parts where !ids.insert(part.id).inserted { return "“\(part.id)” is used twice" }
    var areas: Set<String> = []
    for group in groups where !areas.insert(group.id).inserted {
      return "“\(group.id)” is used twice"
    }
    for part in parts {
      if let group = part.group, !areas.contains(group) { return "No group has the ID “\(group)”" }
    }
    for id in links.flatMap({ [$0.from, $0.to] }) where !ids.contains(id) {
      return "No part has the ID “\(id)”"
    }
    for link in links where link.from == link.to { return "A link joins “\(link.from)” to itself" }
    for step in flows.flatMap(\.steps) {
      guard ids.contains(step.from) else { return "No part has the ID “\(step.from)”" }
      guard let to = step.to else { continue }
      guard ids.contains(to) else { return "No part has the ID “\(to)”" }
      if link(of: step) == nil { return "No link joins “\(step.from)” and “\(to)”" }
    }
    return nil
  }

  // MARK: What stands out

  /// The link a step runs along: the one in its direction, or else the one it answers on.
  func link(of step: Step) -> (line: Int, back: Bool)? {
    if let ahead = links.firstIndex(where: { $0.from == step.from && $0.to == step.to }) {
      return (ahead, false)
    }
    return links.firstIndex { $0.from == step.to && $0.to == step.from }.map { ($0, true) }
  }

  /// What stands out while a step is played or a part is selected.
  struct Focus: Equatable {
    /// The line something travels along, and whether it comes back the other way.
    struct Travel: Hashable {
      let line: Int
      let back: Bool
    }

    /// The parts it is about.
    var on: Set<String>
    /// The parts and lines that stay as they are. The others step back.
    var parts: Set<String>
    var lines: Set<Int>
    var travel: Travel?
  }

  func focus(on step: Step, of steps: [Step]) -> Focus {
    Focus(
      on: Set([step.from, step.to].compactMap { $0 }),
      parts: Set(steps.flatMap { [$0.from, $0.to].compactMap { $0 } }),
      lines: Set(steps.compactMap { link(of: $0)?.line }),
      travel: link(of: step).map { Focus.Travel(line: $0.line, back: $0.back) })
  }

  func focus(on part: String) -> Focus {
    let own = links.indices.filter { links[$0].from == part || links[$0].to == part }
    return Focus(
      on: [part], parts: Set([part] + own.flatMap { [links[$0].from, links[$0].to] }),
      lines: Set(own))
  }
}

extension Diagram.Step {
  /// Long enough to follow the movement and read the sentence once.
  var readingTime: Duration {
    let letters = say.utf16.count + (sends ?? "").utf16.count
    return .milliseconds(min(8000, max(2800, 1200 + letters * 45)))
  }
}
