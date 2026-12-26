import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import UniformTypeIdentifiers

// Turns a file someone picked into what a message carries: plain text, or a picture without its
// metadata. Follows the web app's `lib/chat-files.ts` and the limits of `packages/core/src/chat.ts`.

extension FileLimits {
  static let bytes = 10 * 1024 * 1024
  /// Pastes from this many characters are attached. Shorter ones stay in the message.
  static let longPaste = 2000
}

/// Something a person chose, dropped or pasted, before it is read.
struct PickedFile: Sendable {
  enum Content: Sendable {
    case url(URL)
    case data(Data)
  }

  var name: String
  var content: Content
  /// Came from a long paste, so its text can move into the message.
  var pasted = false

  init(_ url: URL) {
    name = url.lastPathComponent
    content = .url(url)
  }

  init(name: String, data: Data, pasted: Bool = false) {
    self.name = name
    content = .data(data)
    self.pasted = pasted
  }

  /// Reads no more than the limit allows, so a huge file is refused without being loaded.
  fileprivate func load() throws -> Data {
    switch content {
    case .data(let data): return data
    case .url(let url):
      let scoped = url.startAccessingSecurityScopedResource()
      defer { if scoped { url.stopAccessingSecurityScopedResource() } }
      if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize {
        if size == 0 { throw Problem(FileReading.empty) }
        if size > FileLimits.bytes { throw Problem(FileReading.tooBig) }
      }
      return try Data(contentsOf: url)
    }
  }

  fileprivate var type: UTType? {
    if case .url(let url) = content,
      let type = try? url.resourceValues(forKeys: [.contentTypeKey]).contentType
    {
      return type
    }
    return UTType(filenameExtension: (name as NSString).pathExtension)
  }
}

enum FileReading {
  static let empty = "This file is empty."
  static let tooBig = "Choose a file up to 10 MB."
  static let tooLong = "Choose a shorter file (up to 48,000 characters)."
  private static let unreadable = "Use UTF-8 text, a PDF, a Word document (.docx) or an image."

  /// Reads a file for a message. Throws a `Problem` that says what to do instead.
  static func read(_ file: PickedFile) throws -> ChatFile {
    let name = file.name
    let ending = (name as NSString).pathExtension.lowercased()
    let type = file.type
    let image =
      ["png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "hif"].contains(ending)
      || [UTType.png, .jpeg, .webP, .gif, .heic, .heif].contains { type?.conforms(to: $0) == true }
    let pdf = ending == "pdf" || type?.conforms(to: .pdf) == true
    do {
      let data = try file.load()
      if data.isEmpty { throw Problem(empty) }
      if data.count > FileLimits.bytes { throw Problem(tooBig) }
      if let problem = nameProblem(name) { throw Problem(problem) }
      try Task.checkCancellation()
      if image {
        return ChatFile(kind: "image", name: name, png: try png(ofImage: data))
      }
      let word = ending == "docx"
      if !word && !pdf && data.count > FileLimits.characters * 4 { throw Problem(tooLong) }
      var text: String
      var firstPage: String?
      if pdf {
        (text, firstPage) = try contents(ofPDF: data)
      } else {
        text = word ? try WordDocument.text(of: data) : try decode(data)
      }
      if isBlank(text) { throw Problem("This file contains no text.") }
      if text.utf16.count > FileLimits.characters { throw Problem(tooLong) }
      if let problem = textProblem(text) { throw Problem(problem) }
      return ChatFile(kind: "text", name: name, text: text, firstPagePng: firstPage)
    } catch let problem as Problem {
      throw problem
    } catch let cancelled as CancellationError {
      throw cancelled
    } catch {
      throw Problem(
        image
          ? "Could not read this image. Try a JPEG or PNG."
          : pdf ? "Choose a readable, unlocked PDF." : unreadable)
    }
  }

  // MARK: Rules

  /// A file's name is a label only, never a path.
  static func nameProblem(_ name: String) -> String? {
    let bad =
      name.isEmpty || name.utf16.count > 255 || isBlank(name) || name == "." || name == ".."
      || name.unicodeScalars.contains { "/\\:`".unicodeScalars.contains($0) || isHidden($0) }
    return bad ? "Choose a file with a simple name." : nil
  }

  static func textProblem(_ text: String) -> String? {
    let hidden = text.unicodeScalars.contains { !["\n", "\r", "\t"].contains($0) && isHidden($0) }
    return hidden ? "This file contains binary data or hidden characters." : nil
  }

  /// What is wrong with all of a message's files together.
  static func problem(_ files: [ChatFile]) -> String? {
    let characters = files.reduce(0) { $0 + ($1.kind == "text" ? $1.text?.utf16.count ?? 0 : 0) }
    return characters > FileLimits.characters
      ? "Attach up to 48,000 characters of text per message." : nil
  }

  /// A long paste as plain text to attach, or nil when it belongs in the message.
  static func longPaste(_ pasted: String) -> String? {
    let text = visible(pasted)
    return text.utf16.count >= FileLimits.longPaste ? text : nil
  }

  /// Web pages and PDFs often carry invisible characters, which attachments reject.
  private static func visible(_ text: String) -> String {
    var kept = String.UnicodeScalarView()
    for scalar in lines(text).unicodeScalars
    where scalar == "\n" || scalar == "\t" || !isHidden(scalar) {
      kept.append(scalar)
    }
    return String(kept)
  }

  /// With one kind of line ending.
  static func lines(_ text: String) -> String {
    text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
  }

  private static func isHidden(_ scalar: Unicode.Scalar) -> Bool {
    let category = scalar.properties.generalCategory
    return category == .control || category == .format
  }

  static func isBlank(_ text: String) -> Bool {
    text.unicodeScalars.allSatisfy { $0.properties.isWhitespace || $0 == "\u{feff}" }
  }

  private struct NotText: Error {}

  fileprivate static func decode(_ data: Data) throws -> String {
    var bytes = data
    if bytes.starts(with: [0xef, 0xbb, 0xbf]) { bytes = bytes.dropFirst(3) }
    guard let text = String(data: bytes, encoding: .utf8) else { throw NotText() }
    return text
  }

  // MARK: Pictures

  private static func png(ofImage data: Data) throws -> String {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = (facts[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
      let height = (facts[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
      width > 0, height > 0
    else { throw NotText() }
    // Never decoded larger than it can be sent, and turned the way the camera was held.
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: max(1, floor(max(width, height) * scale(width, height))),
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      throw NotText()
    }
    return try png(image, maxBase64: FileLimits.imageBase64)
  }

  /// How much a picture shrinks to stay within what a model reads.
  private static func scale(_ width: Double, _ height: Double) -> Double {
    min(
      1, Double(FileLimits.edge) / max(width, height),
      (Double(FileLimits.pixels) / (width * height)).squareRoot())
  }

  /// Draws only the visible pixels again, which drops metadata, and shrinks until it fits.
  static func png(_ image: CGImage, maxBase64: Int, on background: CGColor? = nil) throws -> String {
    let width = Double(image.width)
    let height = Double(image.height)
    var scale = scale(width, height)
    while true {
      try Task.checkCancellation()
      let size = CGSize(
        width: max(1, floor(width * scale)), height: max(1, floor(height * scale)))
      guard
        let context = CGContext(
          data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
          bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { throw Problem("Could not prepare this image.") }
      if let background {
        context.setFillColor(background)
        context.fill(CGRect(origin: .zero, size: size))
      }
      context.interpolationQuality = .high
      context.draw(image, in: CGRect(origin: .zero, size: size))
      let data = NSMutableData()
      guard let drawn = context.makeImage(),
        let destination = CGImageDestinationCreateWithData(
          data, UTType.png.identifier as CFString, 1, nil)
      else { throw Problem("Could not prepare this image.") }
      CGImageDestinationAddImage(destination, drawn, nil)
      guard CGImageDestinationFinalize(destination) else {
        throw Problem("Could not prepare this image.")
      }
      if (data.length + 2) / 3 * 4 <= maxBase64 { return data.base64EncodedString() }
      scale *= 0.8
    }
  }

  // MARK: PDF

  private static func contents(ofPDF data: Data) throws -> (String, String?) {
    guard let document = PDFDocument(data: data), !document.isLocked else { throw NotText() }
    if document.pageCount > 100 { throw Problem("Choose a PDF with up to 100 pages.") }
    var text = ""
    for index in 0..<document.pageCount {
      try Task.checkCancellation()
      text += (document.page(at: index)?.string ?? "") + "\n"
      if text.utf16.count > FileLimits.characters { throw Problem(tooLong) }
    }
    text = visible(text).trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { throw Problem("No text found. Attach scanned pages as images.") }
    // A page that cannot be drawn does not keep its text from being shared.
    return (text, try? document.page(at: 0).flatMap(firstPage))
  }

  private static func firstPage(_ page: PDFPage) throws -> String? {
    let bounds = page.bounds(for: .cropBox)
    let turned = page.rotation % 180 != 0
    let shown = turned ? CGSize(width: bounds.height, height: bounds.width) : bounds.size
    guard shown.width > 0, shown.height > 0 else { return nil }
    let scale = 1200 / max(shown.width, shown.height)
    let size = CGSize(width: ceil(shown.width * scale), height: ceil(shown.height * scale))
    guard
      let context = CGContext(
        data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
        bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    context.fill(CGRect(origin: .zero, size: size))
    context.scaleBy(x: scale, y: scale)
    page.draw(with: .cropBox, to: context)
    guard let image = context.makeImage() else { return nil }
    return try png(image, maxBase64: FileLimits.firstPageBase64)
  }
}
