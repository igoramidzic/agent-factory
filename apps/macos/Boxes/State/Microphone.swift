import AVFoundation
import AppKit

/// An open microphone, or something that stands in for one in a test.
@MainActor
protocol SpeechSource: AnyObject {
  /// Turns it off once the end of the last word has been passed on.
  func finish() async
  /// Turns it off now.
  func close()
}

/// The person's microphone. It is asked for only when they press Dictate, and heard only until
/// they stop. Follows the web app's `lib/microphone.ts`.
@MainActor
final class Microphone: SpeechSource {
  /// Collects what the audio thread hears into pieces of even length.
  private final class Pieces: @unchecked Sendable {
    private let lock = NSLock()
    private var samples: [Float] = []
    private var rate = 48_000.0

    func add(_ buffer: AVAudioPCMBuffer) -> [(samples: [Float], rate: Double)] {
      guard let channels = buffer.floatChannelData, buffer.frameLength > 0 else { return [] }
      let count = Int(buffer.format.channelCount)
      lock.lock()
      defer { lock.unlock() }
      if buffer.format.sampleRate != rate {
        rate = buffer.format.sampleRate
        samples = []
      }
      let stride = buffer.stride
      for frame in 0..<Int(buffer.frameLength) {
        var sum: Float = 0
        for channel in 0..<count { sum += channels[channel][frame * stride] }
        samples.append(sum / Float(count))
      }
      let size = Int(rate * Speech.piece)
      var out: [(samples: [Float], rate: Double)] = []
      while samples.count >= size {
        out.append((Array(samples.prefix(size)), rate))
        samples.removeFirst(size)
      }
      return out
    }

    func rest() -> (samples: [Float], rate: Double)? {
      lock.lock()
      defer { lock.unlock() }
      guard !samples.isEmpty else { return nil }
      defer { samples = [] }
      return (samples, rate)
    }
  }

  private let engine = AVAudioEngine()
  private let pieces = Pieces()
  private let rate: Double
  private var onAudio: ((Data, Double) -> Void)?
  private let onLost: () -> Void
  private var observer: NSObjectProtocol?

  /// Asks for permission if the Mac needs to, then passes on audio until it is closed.
  static func open(
    rate: Int, onAudio: @escaping (Data, Double) -> Void, onLost: @escaping () -> Void
  ) async throws -> SpeechSource {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: break
    case .notDetermined:
      guard await AVCaptureDevice.requestAccess(for: .audio) else { throw blocked }
    default: throw blocked
    }
    guard AVCaptureDevice.default(for: .audio) != nil else {
      throw Problem("No microphone was found. Connect one and try again.")
    }
    let microphone = Microphone(rate: Double(rate), onAudio: onAudio, onLost: onLost)
    try microphone.listen()
    return microphone
  }

  private static let blocked = Problem(
    "Boxes is not allowed to use the microphone. Allow it in System Settings under Privacy & Security, then try again."
  )
  private static let unavailable = Problem(
    "Your microphone is unavailable. Another app may be using it.")

  private init(
    rate: Double, onAudio: @escaping (Data, Double) -> Void, onLost: @escaping () -> Void
  ) {
    self.rate = rate
    self.onAudio = onAudio
    self.onLost = onLost
    // The device changed: headphones were plugged in, or the microphone was pulled out.
    observer = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.changed() }
    }
  }

  private func listen() throws {
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { throw Self.unavailable }
    let pieces = pieces
    input.removeTap(onBus: 0)
    input.installTap(
      onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate * Speech.piece), format: format
    ) { [weak self] buffer, _ in
      let ready = pieces.add(buffer)
      guard !ready.isEmpty else { return }
      DispatchQueue.main.async { [weak self] in
        MainActor.assumeIsolated { ready.forEach { self?.pass($0.samples, $0.rate) } }
      }
    }
    engine.prepare()
    do { try engine.start() } catch { throw Self.unavailable }
  }

  private func pass(_ samples: [Float], _ from: Double) {
    onAudio?(Speech.pcm(samples, from: from, to: rate), Speech.loudness(samples))
  }

  private func changed() {
    guard onAudio != nil, !engine.isRunning else { return }
    guard AVCaptureDevice.default(for: .audio) != nil, (try? listen()) != nil else {
      return onLost()
    }
  }

  func finish() async {
    // People press stop as they say their last word, and sound takes a moment to arrive.
    if engine.isRunning { try? await Task.sleep(for: .milliseconds(200)) }
    if let rest = pieces.rest() { pass(rest.samples, rest.rate) }
    close()
  }

  func close() {
    guard onAudio != nil else { return }
    onAudio = nil
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    engine.inputNode.removeTap(onBus: 0)
    // Turns off the menu bar's recording light.
    engine.stop()
  }
}

/// The two notes around a dictation.
@MainActor
enum DictationTone {
  private static var players: [AVAudioPlayer] = []

  static func play(starting: Bool) {
    // A script has nobody to tell.
    guard !Storage.scripted, let player = try? AVAudioPlayer(data: Speech.tone(starting: starting)) else { return }
    players = [player]
    player.play()
  }
}
