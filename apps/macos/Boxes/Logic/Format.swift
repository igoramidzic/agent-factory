import Foundation

enum Format {
  private static let fractional: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()

  private static let whole: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter
  }()

  private static let clock: DateFormatter = {
    let formatter = DateFormatter()
    formatter.dateFormat = "HH:mm"
    return formatter
  }()

  private static let lock = NSLock()
  private static var parsed: [String: Date] = [:]

  /// Parses the API's timestamps. Cached: the same few strings are asked for on every render.
  static func date(_ iso: String?) -> Date? {
    guard let iso, !iso.isEmpty else { return nil }
    lock.lock()
    defer { lock.unlock() }
    if let known = parsed[iso] { return known }
    guard let date = fractional.date(from: iso) ?? whole.date(from: iso) else { return nil }
    if parsed.count > 20_000 { parsed.removeAll(keepingCapacity: true) }
    parsed[iso] = date
    return date
  }

  static func millis(_ iso: String?) -> Double? {
    date(iso).map { $0.timeIntervalSince1970 * 1000 }
  }

  /// "850ms", "12s", "3m 05s", "1h 02m".
  static func duration(_ ms: Double) -> String {
    guard ms.isFinite, ms >= 0 else { return "0s" }
    if ms < 1000 { return "\(Int(ms.rounded()))ms" }
    let seconds = Int(ms / 1000)
    if seconds < 60 { return "\(seconds)s" }
    let minutes = seconds / 60
    if minutes < 60 { return "\(minutes)m \(String(format: "%02d", seconds % 60))s" }
    return "\(minutes / 60)h \(String(format: "%02d", minutes % 60))m"
  }

  /// For a time that counts up on screen: whole seconds from 0s.
  static func elapsed(_ ms: Double) -> String {
    ms < 1000 ? "0s" : duration(ms)
  }

  /// The time of day, 24-hour, to the minute.
  static func time(_ iso: String) -> String {
    guard let date = date(iso) else { return "" }
    return clock.string(from: date)
  }

  /// "Today", "Yesterday" or "Mon, Dec 21", with the year when it is another one.
  static func day(_ iso: String, now: Date = Date()) -> String {
    guard let day = date(iso) else { return "" }
    let calendar = Calendar.current
    if calendar.isDate(day, inSameDayAs: now) { return "Today" }
    if let before = calendar.date(byAdding: .day, value: -1, to: now),
      calendar.isDate(day, inSameDayAs: before)
    {
      return "Yesterday"
    }
    let style = Date.FormatStyle.dateTime.weekday(.abbreviated).day().month(.abbreviated)
    let year = calendar.component(.year, from: day) != calendar.component(.year, from: now)
    return day.formatted(year ? style.year() : style)
  }

  /// "AL" for "Ada Lovelace": first and last initials, or the first two letters of one word.
  static func initials(_ name: String) -> String {
    let words = name.split(whereSeparator: \.isWhitespace)
    guard let first = words.first else { return "?" }
    if words.count > 1, let last = words.last {
      return (String(first.prefix(1)) + String(last.prefix(1))).uppercased()
    }
    return String(first.prefix(2)).uppercased()
  }

  static func count(_ value: Int, _ singular: String, _ plural: String? = nil) -> String {
    "\(value) \(value == 1 ? singular : (plural ?? singular + "s"))"
  }

  static func tokens(_ value: Int) -> String {
    if value >= 1_000_000 { return String(format: "%.1fM", Double(value) / 1_000_000) }
    if value >= 1000 { return "\(Int((Double(value) / 1000).rounded()))k" }
    return String(value)
  }
}

// MARK: - Repositories

/// Plain Git catalogs can supply an HTTPS clone URL instead of a project path.
private func webRemote(_ slug: String?) -> URLComponents? {
  guard let slug, slug.range(of: #"^https?://"#, options: [.regularExpression, .caseInsensitive]) != nil,
    var components = URLComponents(string: slug)
  else { return nil }
  components.path = components.path.replacingOccurrences(
    of: #"\.git/?$"#, with: "", options: .regularExpression)
  return components
}

/// The repository a task works in, as a short path.
func repoTarget(tla: String?, repo: String?, slug: String?) -> String? {
  if let path = webRemote(slug)?.path.dropFirst(), !path.isEmpty { return String(path) }
  if let slug, !slug.isEmpty,
    slug.range(of: #"^(?:[a-z]+:|[^/]+@|[~./])"#, options: [.regularExpression, .caseInsensitive])
      == nil
  {
    return slug
  }
  if let tla, let repo, !tla.isEmpty, !repo.isEmpty { return "\(tla)/\(repo)" }
  return repo ?? tla
}

extension TaskDto {
  var target: String? { repoTarget(tla: tla, repo: repo, slug: repoSlug) }

  /// Where the repository can be opened in a browser.
  var repositoryURL: URL? {
    if let repoUrl { return URL(string: repoUrl) }
    return webRemote(repoSlug)?.url
  }

  var lastActivity: String { max(updatedAt, createdAt) }
}

// MARK: - Models

enum Effort {
  static let all = ["low", "medium", "high"]

  static func label(_ effort: String?) -> String {
    switch effort {
    case "low": "Light"
    case "medium": "Medium"
    case "high": "High"
    default: ""
    }
  }
}

/// "vertex:claude-sonnet-4-5@20250929" reads as "Claude Sonnet 4.5".
func modelName(_ id: String) -> String {
  var name = id
  if let colon = name.firstIndex(of: ":") { name = String(name[name.index(after: colon)...]) }
  if let at = name.firstIndex(of: "@") { name = String(name[..<at]) }
  let parts = name.split(whereSeparator: { "-_ ".contains($0) }).map(String.init)
  var words: [String] = []
  var previousWasVersion = false
  for part in parts {
    let numeric = !part.isEmpty && part.allSatisfy(\.isNumber)
    // A trailing date is not part of the name.
    if numeric && part.count >= 6 { continue }
    if numeric && previousWasVersion, let last = words.popLast() {
      words.append(last + "." + part)
    } else if part.lowercased() == "gpt" {
      words.append("GPT")
    } else {
      words.append(part.prefix(1).uppercased() + part.dropFirst())
    }
    previousWasVersion = numeric
  }
  return words.isEmpty ? id : words.joined(separator: " ")
}
