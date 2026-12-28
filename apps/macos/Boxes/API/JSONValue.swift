import Foundation

/// Any JSON. Event payloads are not part of the API contract, so they are read field by field.
enum JSONValue: Codable, Equatable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Double.self) {
      self = .number(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else if let value = try? container.decode([JSONValue].self) {
      self = .array(value)
    } else {
      self = .object(try container.decode([String: JSONValue].self))
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .bool(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .string(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    }
  }

  var string: String? {
    if case .string(let value) = self { value } else { nil }
  }

  var bool: Bool? {
    if case .bool(let value) = self { value } else { nil }
  }

  var number: Double? {
    if case .number(let value) = self, value.isFinite { value } else { nil }
  }

  var object: [String: JSONValue]? {
    if case .object(let value) = self { value } else { nil }
  }

  var array: [JSONValue]? {
    if case .array(let value) = self { value } else { nil }
  }

  /// What JavaScript would call truthy.
  var truthy: Bool {
    switch self {
    case .null: false
    case .bool(let value): value
    case .number(let value): value != 0 && !value.isNaN
    case .string(let value): !value.isEmpty
    case .array, .object: true
    }
  }
}

typealias Payload = [String: JSONValue]

extension JSONValue {
  /// Reads a part whose shape is known. Nil where it has another shape.
  func decode<T: Decodable>(_ type: T.Type) -> T? {
    guard let data = try? JSONEncoder().encode(self) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }
}

extension Dictionary where Key == String, Value == JSONValue {
  /// The first of `keys` holding a string that is not blank.
  func str(_ keys: String...) -> String? {
    for key in keys {
      if let value = self[key]?.string,
        !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      {
        return value
      }
    }
    return nil
  }

  func num(_ keys: String...) -> Double? {
    for key in keys {
      if let value = self[key]?.number { return value }
    }
    return nil
  }

  func int(_ keys: String...) -> Int? {
    for key in keys {
      // `Int(value)` would stop the app at a number that is too large for one.
      if let value = self[key]?.number { return Int(exactly: value.rounded(.towardZero)) }
    }
    return nil
  }

  /// Only a literal `true`.
  func isTrue(_ key: String) -> Bool { self[key] == .bool(true) }

  func truthy(_ key: String) -> Bool { self[key]?.truthy ?? false }

  func record(_ key: String) -> Payload? { self[key]?.object }

  /// The whole payload in a known shape.
  func decode<T: Decodable>(_ type: T.Type) -> T? { JSONValue.object(self).decode(type) }

  func decode<T: Decodable>(_ type: T.Type, _ key: String) -> T? { self[key]?.decode(type) }

  func strings(_ key: String) -> [String] { (self[key]?.array ?? []).compactMap(\.string) }

  func records(_ key: String) -> [Payload] { (self[key]?.array ?? []).compactMap(\.object) }
}
