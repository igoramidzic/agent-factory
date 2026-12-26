import Foundation

/// Addresses of a repository's files on its code host.
enum HostLink {
  static func trimmed(_ home: String) -> String {
    home.replacingOccurrences(of: #"(?:\.git)?/*$"#, with: "", options: .regularExpression)
  }

  /// "GitHub" or "GitLab".
  static func name(_ provider: String?) -> String { provider == "gitlab" ? "GitLab" : "GitHub" }

  /// One file at a branch or commit, from one of its lines on. Nil for a host whose addresses
  /// are not known.
  static func file(
    _ home: String?, ref: String, path: String, lines: ClosedRange<Int>? = nil
  ) -> URL? {
    guard let home, let provider = HostLogo.provider(of: home) else { return nil }
    let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: ";?#"))
    guard let ref = ref.addingPercentEncoding(withAllowedCharacters: allowed),
      let path = path.addingPercentEncoding(withAllowedCharacters: allowed)
    else { return nil }
    let gitlab = provider == "gitlab"
    var address = trimmed(home) + (gitlab ? "/-/blob/" : "/blob/") + ref + "/" + path
    if let lines {
      address += "#L\(lines.lowerBound)"
      if lines.count > 1 { address += (gitlab ? "-" : "-L") + String(lines.upperBound) }
    }
    return URL(string: address)
  }
}

extension Format {
  /// How long ago something was: "just now", "5m ago", "3h ago", "2d ago". Follows the web
  /// app's `formatAge`.
  static func ago(_ iso: String?, now: Date = Date()) -> String {
    guard let date = date(iso) else { return "?" }
    let seconds = max(0, now.timeIntervalSince(date))
    if seconds < 60 { return "just now" }
    let minutes = Int(seconds / 60)
    if minutes < 60 { return "\(minutes)m ago" }
    let hours = minutes / 60
    return hours < 48 ? "\(hours)h ago" : "\(hours / 24)d ago"
  }
}
