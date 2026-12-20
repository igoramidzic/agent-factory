import AppKit
import CoreText
import SwiftUI

/// Geist and Geist Mono, the web app's two faces. They ship as variable fonts, so a weight is
/// a position on the weight axis instead of a separate file. Falls back to the system faces.
enum Typeface {
  private static let weightAxis = NSNumber(value: 2_003_265_652)  // 'wght'
  private static let lock = NSLock()
  private static var cache: [String: NSFont] = [:]

  /// Registers the bundled fonts once. Safe to call from anywhere.
  static let available: Bool = {
    let urls = Bundle.main.urls(forResourcesWithExtension: "woff2", subdirectory: nil) ?? []
    for url in urls {
      CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }
    let probe = NSFont(descriptor: NSFontDescriptor(fontAttributes: [.family: "Geist"]), size: 12)
    return probe?.familyName == "Geist"
  }()

  static func sans(_ size: CGFloat, _ weight: NSFont.Weight = .regular) -> NSFont {
    font(family: "Geist", size: size, weight: weight)
      ?? .systemFont(ofSize: size, weight: weight)
  }

  static func mono(_ size: CGFloat, _ weight: NSFont.Weight = .regular) -> NSFont {
    font(family: "Geist Mono", size: size, weight: weight)
      ?? .monospacedSystemFont(ofSize: size, weight: weight)
  }

  private static func axisValue(_ weight: NSFont.Weight) -> Int {
    switch weight {
    case .medium: 500
    case .semibold: 600
    case .bold, .heavy, .black: 700
    case .light, .thin, .ultraLight: 300
    default: 400
    }
  }

  private static func font(family: String, size: CGFloat, weight: NSFont.Weight) -> NSFont? {
    guard available else { return nil }
    let value = axisValue(weight)
    let key = "\(family)|\(size)|\(value)"
    lock.lock()
    defer { lock.unlock() }
    if let cached = cache[key] { return cached }
    let descriptor = NSFontDescriptor(fontAttributes: [
      .family: family,
      .variation: [weightAxis: NSNumber(value: value)],
    ])
    guard let font = NSFont(descriptor: descriptor, size: size), font.familyName == family else {
      return nil
    }
    cache[key] = font
    return font
  }
}

extension Font.Weight {
  fileprivate var appKit: NSFont.Weight {
    switch self {
    case .medium: .medium
    case .semibold: .semibold
    case .bold: .bold
    case .light: .light
    default: .regular
    }
  }
}

extension Font {
  /// The interface face at a fixed size, as the web app sets it in pixels.
  static func app(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
    Font(Typeface.sans(size, weight.appKit) as CTFont)
  }

  static func mono(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
    Font(Typeface.mono(size, weight.appKit) as CTFont)
  }
}
