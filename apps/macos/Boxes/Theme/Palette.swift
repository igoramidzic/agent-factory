import AppKit
import SwiftUI

/// A colour in sRGB, kept as numbers so palettes can be mixed before they become `Color`s.
struct RGB: Equatable, Sendable {
  var r: Double
  var g: Double
  var b: Double

  init(_ r: Double, _ g: Double, _ b: Double) {
    self.r = r
    self.g = g
    self.b = b
  }

  init(hex: UInt32) {
    self.init(
      Double((hex >> 16) & 0xff) / 255,
      Double((hex >> 8) & 0xff) / 255,
      Double(hex & 0xff) / 255
    )
  }

  /// The web app's light and dark themes are written in OKLCH.
  static func oklch(_ lightness: Double, _ chroma: Double = 0, _ hue: Double = 0) -> RGB {
    let radians = hue * .pi / 180
    let a = chroma * cos(radians)
    let b = chroma * sin(radians)
    let l = pow(lightness + 0.3963377774 * a + 0.2158037573 * b, 3)
    let m = pow(lightness - 0.1055613458 * a - 0.0638541728 * b, 3)
    let s = pow(lightness - 0.0894841775 * a - 1.2914855480 * b, 3)
    func gamma(_ linear: Double) -> Double {
      let value = min(1, max(0, linear))
      return value <= 0.0031308 ? 12.92 * value : 1.055 * pow(value, 1 / 2.4) - 0.055
    }
    return RGB(
      gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
      gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
      gamma(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
    )
  }

  /// `amount` of `other` over this colour.
  func mix(_ other: RGB, _ amount: Double) -> RGB {
    RGB(
      r + (other.r - r) * amount,
      g + (other.g - g) * amount,
      b + (other.b - b) * amount
    )
  }

  var color: Color { Color(.sRGB, red: r, green: g, blue: b, opacity: 1) }
  var nsColor: NSColor { NSColor(srgbRed: r, green: g, blue: b, alpha: 1) }
}

/// The same tokens the web app's stylesheet defines, one set per theme.
struct Palette: Equatable, Sendable {
  var isDark: Bool
  var background: RGB
  var foreground: RGB
  var card: RGB
  var popover: RGB
  var primary: RGB
  var primaryForeground: RGB
  var muted: RGB
  var mutedForeground: RGB
  var accent: RGB
  var border: RGB
  var input: RGB
  var ring: RGB
  var positive: RGB
  var negative: RGB
  var warning: RGB
  var info: RGB
  var selection: RGB
  /// The marks sub-agents wear. The presets use their primary colour.
  var agent: RGB

  /// The sidebar sits a little apart from the page: muted mixed into the background.
  var sidebar: RGB { background.mix(muted, 0.55) }
  /// The composer box: a card on light themes, the muted surface on dark ones.
  var composer: RGB { isDark ? muted : card }
}

extension Palette {
  static let light = Palette(
    isDark: false,
    background: .oklch(0.982),
    foreground: .oklch(0.205),
    card: .oklch(1),
    popover: .oklch(1),
    primary: .oklch(0.205),
    primaryForeground: .oklch(0.985),
    muted: .oklch(0.955),
    mutedForeground: .oklch(0.5),
    accent: .oklch(0.94),
    border: .oklch(0.91),
    input: .oklch(0.87),
    ring: .oklch(0.55),
    positive: .oklch(0.5, 0.11, 152),
    negative: .oklch(0.52, 0.16, 27),
    warning: .oklch(0.55, 0.12, 70),
    info: .oklch(0.52, 0.12, 255),
    selection: .oklch(0.9, 0.05, 255),
    agent: .oklch(0.58, 0.14, 240)
  )

  static let dark = Palette(
    isDark: true,
    background: .oklch(0.17),
    foreground: .oklch(0.94),
    card: .oklch(0.205),
    popover: .oklch(0.225),
    primary: .oklch(0.92),
    primaryForeground: .oklch(0.205),
    muted: .oklch(0.26),
    mutedForeground: .oklch(0.7),
    accent: .oklch(0.27),
    border: .oklch(0.29),
    input: .oklch(0.33),
    ring: .oklch(0.62),
    positive: .oklch(0.75, 0.12, 152),
    negative: .oklch(0.7, 0.14, 25),
    warning: .oklch(0.78, 0.12, 75),
    info: .oklch(0.7, 0.11, 252),
    selection: .oklch(0.4, 0.09, 255),
    agent: .oklch(0.78, 0.13, 230)
  )

  /// A preset theme. The order matches the stylesheet: background, foreground, card, popover,
  /// primary, primary foreground, muted, muted foreground, accent, border, input, positive,
  /// negative, warning, info, selection.
  fileprivate static func preset(dark: Bool, _ hex: [UInt32]) -> Palette {
    let c = hex.map { RGB(hex: $0) }
    return Palette(
      isDark: dark,
      background: c[0],
      foreground: c[1],
      card: c[2],
      popover: c[3],
      primary: c[4],
      primaryForeground: c[5],
      muted: c[6],
      mutedForeground: c[7],
      accent: c[8],
      border: c[9],
      input: c[10],
      ring: c[4],
      positive: c[11],
      negative: c[12],
      warning: c[13],
      info: c[14],
      selection: c[15],
      agent: c[4]
    )
  }
}

enum ThemeID: String, CaseIterable, Identifiable, Sendable {
  case system
  case light
  case dark
  case solarized
  case mint
  case githubLight = "github-light"
  case lavender
  case terracotta
  case nord
  case dracula
  case gruvbox
  case tokyoNight = "tokyo-night"
  case everforest
  case monokai
  case lagoon
  case mulberry

  var id: String { rawValue }

  var label: String {
    switch self {
    case .system: "System"
    case .light: "Light"
    case .dark: "Dark"
    case .solarized: "Solarized Light"
    case .mint: "Mint"
    case .githubLight: "GitHub Light"
    case .lavender: "Lavender"
    case .terracotta: "Terracotta"
    case .nord: "Nord"
    case .dracula: "Dracula"
    case .gruvbox: "Gruvbox"
    case .tokyoNight: "Tokyo Night"
    case .everforest: "Everforest"
    case .monokai: "Monokai"
    case .lagoon: "Lagoon"
    case .mulberry: "Mulberry"
    }
  }

  func palette(systemDark: Bool) -> Palette {
    switch self {
    case .system: systemDark ? .dark : .light
    case .light: .light
    case .dark: .dark
    case .solarized:
      .preset(dark: false, [
        0xf8f1dc, 0x354e56, 0xfff9e8, 0xfffbed, 0x126ba0, 0xfffdf4, 0xede5cc, 0x55686b,
        0xe3dcc0, 0xded6bb, 0xcbc2a7, 0x487220, 0xba322f, 0x8d5f02, 0x166ba0, 0xc9e6df,
      ])
    case .mint:
      .preset(dark: false, [
        0xeff7f4, 0x193932, 0xfbfffd, 0xffffff, 0x00735f, 0xffffff, 0xdfeee8, 0x4c6b63,
        0xcde7dd, 0xcfe1da, 0xb6d1c7, 0x297135, 0xb43650, 0x945912, 0x3864ad, 0xcfe0f7,
      ])
    case .githubLight:
      .preset(dark: false, [
        0xf6f8fa, 0x1f2328, 0xffffff, 0xffffff, 0x0969da, 0xffffff, 0xeaeef2, 0x53606e,
        0xddedff, 0xd8dee4, 0xc1cad4, 0x1a7f37, 0xcf222e, 0x8a5900, 0x6639ba, 0xfff1b8,
      ])
    case .lavender:
      .preset(dark: false, [
        0xf3f1fc, 0x30264a, 0xfdfcff, 0xffffff, 0x6743ba, 0xffffff, 0xeae5fa, 0x665c81,
        0xe1d9f9, 0xddd7ed, 0xc8bde5, 0x14705a, 0xbb3455, 0x905912, 0x325fb0, 0xfbd9e6,
      ])
    case .terracotta:
      .preset(dark: false, [
        0xfff4ec, 0x39241f, 0xfffcf8, 0xfffefd, 0x9c3e20, 0xfffaf5, 0xf7e7dc, 0x705248,
        0xf6d8c5, 0xe7cdbd, 0xd2ac96, 0x236043, 0xa31d45, 0x794c02, 0x28558b, 0xc5e4e2,
      ])
    case .nord:
      .preset(dark: true, [
        0x272e39, 0xeceff4, 0x2e3440, 0x343c4b, 0x88c0d0, 0x202735, 0x3b4556, 0xb0bccf,
        0x465369, 0x424c5e, 0x54617a, 0xa3be8c, 0xef9099, 0xebcb8b, 0x9cbceb, 0x5a4f6b,
      ])
    case .dracula:
      .preset(dark: true, [
        0x21222c, 0xf8f8f2, 0x282a36, 0x30313f, 0xbd93f9, 0x201a30, 0x37394b, 0xb4b6d2,
        0x44475a, 0x404252, 0x595b75, 0x50fa7b, 0xff7979, 0xffb86c, 0x8be9fd, 0x2f5a66,
      ])
    case .gruvbox:
      .preset(dark: true, [
        0x222222, 0xebdbb2, 0x2b2927, 0x32302f, 0xfabd2f, 0x282828, 0x3c3836, 0xbdae93,
        0x504945, 0x48423d, 0x665c54, 0xb8bb26, 0xff8070, 0xfeaa50, 0x83c1b0, 0x3a5f61,
      ])
    case .tokyoNight:
      .preset(dark: true, [
        0x16161e, 0xcdd6ff, 0x1a1b26, 0x202337, 0x7aa2f7, 0x151629, 0x292e42, 0x9da9d2,
        0x333d5e, 0x303653, 0x454f78, 0x9ece6a, 0xf7768e, 0xe0af68, 0x7dcfff, 0x4a3b6b,
      ])
    case .everforest:
      .preset(dark: true, [
        0x232a2e, 0xe1dac3, 0x2d353b, 0x323e41, 0xa7c080, 0x1e2c26, 0x394649, 0xafc2b5,
        0x43554e, 0x445050, 0x576961, 0x83d3a4, 0xed888a, 0xdbbc7f, 0x83c8c0, 0x3a515d,
      ])
    case .monokai:
      .preset(dark: true, [
        0x20211c, 0xf8f8f2, 0x272822, 0x30312a, 0xa6e22e, 0x232619, 0x393a31, 0xbcbca5,
        0x4a4b3e, 0x434438, 0x5d5e50, 0xb1df64, 0xff6994, 0xfdab52, 0x66d9ef, 0x5a4a78,
      ])
    case .lagoon:
      .preset(dark: true, [
        0x081c24, 0xe1f6f5, 0x0e2831, 0x14333d, 0x4ae4ce, 0x042623, 0x193b44, 0xa0c4c8,
        0x184953, 0x284951, 0x47707a, 0xa4e48a, 0xffa69f, 0xffd07a, 0x86c9ff, 0x484579,
      ])
    case .mulberry:
      .preset(dark: true, [
        0x1e1522, 0xfaedf5, 0x281d2d, 0x312439, 0xffa1cd, 0x321326, 0x392a40, 0xcab2ca,
        0x4e304a, 0x4b374f, 0x9e799a, 0x89dfb8, 0xff9081, 0xfbc777, 0xa7c5ff, 0x3e3b70,
      ])
    }
  }
}

private struct PaletteKey: EnvironmentKey {
  static let defaultValue = Palette.light
}

extension EnvironmentValues {
  var palette: Palette {
    get { self[PaletteKey.self] }
    set { self[PaletteKey.self] = newValue }
  }
}
