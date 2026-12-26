import Compression
import Foundation

/// The words of a .docx file. It is a ZIP archive, of which only the document's body is read.
/// Nothing it links to is followed. Follows `wordText` in the web app's `lib/chat-files.ts`.
enum WordDocument {
  private static let limit = 4 * 1024 * 1024

  static func text(of archive: Data) throws -> String {
    guard let body = try entry("word/document.xml", in: [UInt8](archive)) else {
      throw Problem("This Word document has no readable body.")
    }
    guard let source = String(bytes: body, encoding: .utf8) else {
      throw Problem("Could not read this Word document.")
    }
    if source.range(of: "<!DOCTYPE", options: .caseInsensitive) != nil {
      throw Problem("Unsupported Word document.")
    }
    let reader = BodyReader()
    let parser = XMLParser(data: Data(body))
    parser.shouldProcessNamespaces = true
    parser.shouldResolveExternalEntities = false
    parser.delegate = reader
    let parsed = parser.parse()
    if reader.tooLong { throw Problem(FileReading.tooLong) }
    guard parsed else { throw Problem("Could not read this Word document.") }
    guard reader.found else { throw Problem("This Word document has no readable body.") }
    return reader.text
  }

  private struct Broken: Error {}

  /// One file of a ZIP archive, by its place in the archive's own directory.
  private static func entry(_ wanted: String, in bytes: [UInt8]) throws -> [UInt8]? {
    func number(_ at: Int, _ length: Int) throws -> Int {
      guard at >= 0, at + length <= bytes.count else { throw Broken() }
      return (0..<length).reduce(0) { $0 | Int(bytes[at + $1]) << (8 * $1) }
    }
    // The directory's end is the last thing in the file, before a comment of up to 64 KB.
    var end = bytes.count - 22
    let earliest = max(0, end - 65_535)
    while end >= earliest, try number(end, 4) != 0x0605_4b50 { end -= 1 }
    guard end >= earliest, end >= 0 else { throw Broken() }
    var at = try number(end + 16, 4)
    var found: [UInt8]?
    for _ in 0..<(try number(end + 10, 2)) {
      guard try number(at, 4) == 0x0201_4b50 else { throw Broken() }
      let method = try number(at + 10, 2)
      let packed = try number(at + 20, 4)
      let size = try number(at + 24, 4)
      let nameLength = try number(at + 28, 2)
      let header = try number(at + 42, 4)
      guard at + 46 + nameLength <= bytes.count else { throw Broken() }
      if String(decoding: bytes[(at + 46)..<(at + 46 + nameLength)], as: UTF8.self) == wanted {
        if found != nil || max(size, packed) > limit {
          throw Problem("Choose a smaller Word document.")
        }
        guard try number(header, 4) == 0x0403_4b50 else { throw Broken() }
        let start = header + 30 + (try number(header + 26, 2)) + (try number(header + 28, 2))
        guard start + packed <= bytes.count else { throw Broken() }
        found = try unpack(Array(bytes[start..<(start + packed)]), method: method, size: size)
      }
      at += 46 + nameLength + (try number(at + 30, 2)) + (try number(at + 32, 2))
    }
    return found
  }

  private static func unpack(_ packed: [UInt8], method: Int, size: Int) throws -> [UInt8] {
    switch method {
    case 0: return packed
    case 8:
      if size == 0 { return [] }
      // One byte more than it says it holds, so that one which holds more is noticed.
      var out = [UInt8](repeating: 0, count: size + 1)
      let written = compression_decode_buffer(
        &out, out.count, packed, packed.count, nil, COMPRESSION_ZLIB)
      guard written == size else { throw Broken() }
      return Array(out.prefix(size))
    default: throw Broken()
    }
  }

  private final class BodyReader: NSObject, XMLParserDelegate {
    var text = ""
    var found = false
    var tooLong = false
    private var namespace: String?
    private var inBody = false
    private var inText = 0

    func parser(
      _ parser: XMLParser, didStartElement name: String, namespaceURI: String?,
      qualifiedName: String?, attributes: [String: String]
    ) {
      if !found, name == "body" {
        found = true
        inBody = true
        namespace = namespaceURI
        return
      }
      guard inBody, namespaceURI == namespace else { return }
      switch name {
      case "t": inText += 1
      case "tab": text += "\t"
      case "br": text += "\n"
      case "p": if !text.isEmpty { text += "\n" }
      default: break
      }
    }

    func parser(
      _ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?
    ) {
      guard inBody, namespaceURI == namespace else { return }
      if name == "t" { inText -= 1 }
      if name == "body" { inBody = false }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
      guard inBody, inText > 0 else { return }
      text += string
      if text.utf16.count > FileLimits.characters {
        tooLong = true
        parser.abortParsing()
      }
    }
  }
}
