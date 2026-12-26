import AppKit
import SwiftUI

// The microphone and what it hears. Follows the web app's `components/dictation.tsx`.

/// The microphone, which stops the dictation it started.
struct MicrophoneButton: View {
  let dictation: Dictation
  let disabled: Bool
  let start: () -> Void
  @Environment(\.palette) private var palette

  private var label: String {
    switch dictation.phase {
    case .idle: "Dictate"
    case .finishing: "Finishing dictation"
    default: "Stop dictation"
    }
  }

  var body: some View {
    let on = dictation.isListening
    Button {
      if on { dictation.stop() } else { start() }
    } label: {
      if on {
        Image(systemName: "stop.fill").font(.system(size: 12))
      } else if dictation.phase == .finishing && !dictation.sending {
        Spinner(size: 14)
      } else {
        Image(systemName: "mic").font(.system(size: 14))
      }
    }
    .buttonStyle(.icon(size: 28))
    .background(on ? palette.tint(palette.isDark ? 0.15 : 0.1) : .clear, ignoresSafeAreaEdges: [])
    .disabled(disabled || dictation.phase == .finishing)
    .help(label)
    .accessibilityLabel(label)
  }
}

/// How loud the dictation has been, with silence as dots. It grows out of the microphone's button
/// to the left, and once it fills the row the oldest bars fade out there.
struct Waveform: View {
  let dictation: Dictation
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var still

  private static let bar: CGFloat = 2
  private static let pitch: CGFloat = 5

  var body: some View {
    TimelineView(.animation) { time in
      Canvas { context, size in
        let levels = dictation.levels
        let since = time.date.timeIntervalSince(dictation.heardAt) / Speech.piece
        let moved = still ? 1 : min(1, max(0, since))
        let bars = min(levels.count, Int((size.width / Self.pitch).rounded(.up)) + 1)
        for index in 0..<bars {
          let level = levels[levels.count - 1 - index]
          // The newest bar grows as it comes in.
          let height = max(Self.bar, level * size.height * (index == 0 ? moved : 1))
          let x = size.width - Self.bar - (CGFloat(index) - 1 + moved) * Self.pitch
          context.fill(
            Path(CGRect(x: x, y: (size.height - height) / 2, width: Self.bar, height: height)),
            with: .color(palette.mutedForeground.color))
        }
      }
    }
    .frame(height: 20)
    .frame(height: 28)
    .mask {
      LinearGradient(
        stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.35)],
        startPoint: .leading, endPoint: .trailing)
    }
    .accessibilityHidden(true)
  }
}
