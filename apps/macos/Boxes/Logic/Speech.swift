import Foundation

/// Turns what a microphone hears into what a transcription takes. Follows the web app's
/// `lib/microphone.ts`.
enum Speech {
  /// The length of one piece of audio, and of one bar of the waveform.
  static let piece = 0.08

  /// Speech at `rate`, from whatever rate the device records at, as signed 16-bit samples.
  static func pcm(_ samples: [Float], from: Double, to rate: Double) -> Data {
    guard !samples.isEmpty, from > 0, rate > 0 else { return Data() }
    let step = from / rate
    let count = Int((Double(samples.count) / step).rounded())
    var out = Data(capacity: count * 2)
    for index in 0..<count {
      // Average what falls into one new sample. Skipping some would fold high tones into it.
      let start = min(Int(Double(index) * step), samples.count - 1)
      let end = min(max(Int(Double(index + 1) * step), start + 1), samples.count)
      let sum = samples[start..<end].reduce(0, +)
      let sample = max(-1, min(1, sum / Float(end - start)))
      let value = Int16(sample * (sample < 0 ? 32_768 : 32_767))
      withUnsafeBytes(of: value.littleEndian) { out.append(contentsOf: $0) }
    }
    return out
  }

  /// Loudness from 0 (a quiet room) to 1 (shouting). Ordinary speech moves around the middle.
  static func loudness(_ samples: [Float]) -> Double {
    guard !samples.isEmpty else { return 0 }
    let mean = samples.reduce(0) { $0 + Double($1) * Double($1) } / Double(samples.count)
    let decibels = 10 * log10(mean > 0 ? mean : 1e-10)
    return pow(max(0, min(1, (decibels + 50) / 44)), 1.6)
  }

  /// Two soft notes as a sound file: rising as dictation starts, falling as it stops.
  static func tone(starting: Bool) -> Data {
    let rate = 44_100.0
    let notes = starting ? [587.33, 880] : [880, 587.33]
    var samples = [Float](repeating: 0, count: Int(rate * 0.32))
    for (index, frequency) in notes.enumerated() {
      let start = 0.01 + Double(index) * 0.085
      for offset in 0..<Int(rate * 0.21) {
        let time = Double(offset) / rate
        let volume =
          time < 0.012
          ? 0.09 * time / 0.012 : 0.09 * pow(0.0001 / 0.09, min(1, (time - 0.012) / 0.188))
        let at = Int(start * rate) + offset
        if at < samples.count { samples[at] += Float(volume * sin(2 * .pi * frequency * time)) }
      }
    }
    let audio = pcm(samples, from: rate, to: rate)
    var file = Data()
    func text(_ value: String) { file.append(contentsOf: value.utf8) }
    func number(_ value: Int, _ bytes: Int) {
      for index in 0..<bytes { file.append(UInt8(value >> (8 * index) & 0xff)) }
    }
    text("RIFF"); number(36 + audio.count, 4); text("WAVEfmt "); number(16, 4)
    number(1, 2); number(1, 2); number(Int(rate), 4); number(Int(rate) * 2, 4)
    number(2, 2); number(16, 2); text("data"); number(audio.count, 4)
    file.append(audio)
    return file
  }

  /// Puts what was heard between the words around it, with a space where one is missing.
  static func place(_ heard: String, before: String, after: String, limit: Int) -> (
    text: String, cut: Bool
  ) {
    if heard.isEmpty { return (before + after, false) }
    let start = before.last.map { $0.isWhitespace ? "" : " " } ?? ""
    let end = after.first.map { $0.isWhitespace ? "" : " " } ?? ""
    var room =
      limit - before.utf16.count - after.utf16.count - start.utf16.count - end.utf16.count
    let cut = heard.utf16.count > room
    let fits =
      cut
      ? String(
        heard.prefix {
          room -= $0.utf16.count
          return room >= 0
        }) : heard
    return (before + start + fits + end + after, cut)
  }
}
