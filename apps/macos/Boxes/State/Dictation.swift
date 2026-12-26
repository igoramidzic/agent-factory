import AppKit
import Foundation
import Observation

/// Speech becomes ordinary text in the message as it is heard. Until the take is over, `range` is
/// the part that can still change. Words arrive about a second after they are said, so a message
/// sent while someone is speaking waits for the rest of them. Follows the web app's
/// `hooks/use-dictation.ts`.
@MainActor
@Observable
final class Dictation {
  /// `finishing`: the microphone is off and the last words are still on their way.
  enum Phase {
    case idle
    case starting
    case recording
    case finishing
  }

  /// The message box that is dictated into.
  struct Box {
    var text: () -> String
    var write: (String) -> Void
    /// Sends what is written. True: for the next turn, where the page offers that.
    var send: (Bool) -> Void
    var client: APIClient
    var rate: Int
    var sources: [(source: FileSource, prefix: String)]
  }

  /// One time of speaking, from the button to the last word.
  private final class Take {
    let box: Box
    /// The message around the dictated words.
    let before: String
    let after: String
    /// What this take last put in the box. Anything else there is someone's edit.
    var wrote: [String]
    var microphone: SpeechSource?
    var line: TranscriptionLine?
    var recording = false
    /// The message goes out as soon as the last words are in it.
    var queue: Bool?

    init(_ box: Box, at caret: Int) {
      self.box = box
      let text = box.text()
      let source = text as NSString
      let at = min(caret, source.length)
      before = source.substring(to: at)
      after = source.substring(from: at)
      wrote = [text]
    }
  }

  private(set) var phase = Phase.idle
  /// The last words are still coming, and then the message goes out.
  private(set) var sending = false
  /// Shown until the message it was about changes.
  private var trouble: (text: String, about: String)?
  private var before = ""
  private var after = ""
  @ObservationIgnored private var take: Take?

  /// How loud each piece of audio was, for the waveform. Read as it draws, not watched.
  @ObservationIgnored private(set) var levels: [Double] = []
  @ObservationIgnored private(set) var heardAt = Date.distantPast

  typealias Opener = @MainActor (
    _ rate: Int, _ onAudio: @escaping (Data, Double) -> Void, _ onLost: @escaping () -> Void
  ) async throws -> SpeechSource

  /// Opens the microphone. A test puts something here that hears nothing.
  static var open: Opener = { rate, onAudio, onLost in
    try await Microphone.open(rate: rate, onAudio: onAudio, onLost: onLost)
  }

  private static func reason(_ cut: TranscriptionLine.Cut) -> String {
    switch cut {
    case .limit: "Dictation stopped after nine minutes. Start again to go on."
    case .late: "Your last words took too long to arrive. Check the end of your message."
    }
  }

  var isOn: Bool { phase != .idle }
  var isListening: Bool { phase == .starting || phase == .recording }
  /// Something may have been said that is not in the message yet.
  var isSpeaking: Bool { phase == .recording || phase == .finishing }

  func problem(in text: String) -> String? { trouble?.about == text ? trouble?.text : nil }

  /// Where the dictated words are in the message, in UTF-16.
  func range(in text: String) -> NSRange {
    let length = text.utf16.count
    let start = text.hasPrefix(before) ? before.utf16.count : length
    return NSRange(location: start, length: max(0, length - after.utf16.count - start))
  }

  // MARK: Starting and stopping

  func start(_ box: Box, at caret: Int) {
    guard take == nil else { return }
    trouble = nil
    let take = Take(box, at: caret)
    self.take = take
    levels = []
    before = take.before
    after = take.after
    phase = .starting
    Task { await begin(take) }
  }

  private func begin(_ take: Take) async {
    do {
      let microphone = try await Self.open(
        take.box.rate,
        { [weak self, weak take] audio, level in
          take?.line?.send(audio)
          self?.levels.append(level)
          self?.heardAt = Date()
        },
        { [weak self, weak take] in if let take { self?.finish(take) } })
      // Sent, closed or left while the Mac was asking.
      guard self.take === take else { return microphone.close() }
      take.microphone = microphone
    } catch {
      guard self.take === take else { return }
      settle()
      trouble = (errorMessage(error), take.wrote.last ?? "")
      return
    }
    take.line = TranscriptionLine(
      take.box.client, sources: take.box.sources,
      handlers: .init(
        onText: { [weak self] in self?.write(take, $0) },
        onDone: { [weak self] in self?.done(take, $0, $1) },
        onError: { [weak self] message in
          guard let self, self.take === take else { return }
          self.settle()
          self.trouble = (message, take.wrote.last ?? "")
        }))
    take.recording = true
    DictationTone.play(starting: true)
    phase = .recording
    announce("Listening. Press Escape to stop or Enter to send.")
  }

  private func write(_ take: Take, _ heard: String) {
    guard self.take === take else { return }
    let (next, cut) = Speech.place(
      heard, before: take.before, after: take.after, limit: ComposerTextView.maxLength)
    take.wrote = take.wrote.suffix(20) + [next]
    take.box.write(next)
    if cut {
      trouble = ("Your message has reached its longest.", next)
      settle()
    }
  }

  private func done(_ take: Take, _ heard: String, _ cut: TranscriptionLine.Cut?) {
    guard self.take === take else { return }
    write(take, heard)
    // Not while the message is too long to hold all that was said.
    let queue = self.take === take ? take.queue : nil
    settle()
    if let cut {
      trouble = (Self.reason(cut), take.wrote.last ?? "")
    } else if let queue {
      let text = take.box.text()
      if FileReading.isBlank(text) {
        trouble = ("Nothing was heard. Check your microphone and try again.", text)
      } else {
        take.box.send(queue)
      }
    }
  }

  /// Stops listening. The rest of the words follow, and then `done`.
  private func finish(_ take: Take) {
    guard take.recording else { return }
    take.recording = false
    DictationTone.play(starting: false)
    phase = .finishing
    announce(take.queue == nil ? "Finishing dictation." : "Sending once your last words are in.")
    Task {
      await take.microphone?.finish()
      take.line?.stop()
    }
  }

  /// Keeps the message here, also when it was about to be sent.
  func stop() {
    guard let take else { return }
    // Still asking for permission: nothing has been said yet.
    guard take.line != nil else { return settle() }
    take.queue = nil
    sending = false
    finish(take)
  }

  /// Sends the message, with what is still being said. Returns false when nobody is dictating,
  /// and the box is to send it itself.
  func send(queue: Bool) -> Bool {
    guard let take, take.line != nil else {
      settle()
      return false
    }
    if take.queue == nil {
      take.queue = queue
      sending = true
      finish(take)
    }
    return true
  }

  /// Keeps what is in the box as it stands and lets go of the microphone and the connection.
  func settle() {
    guard let take else { return }
    self.take = nil
    take.line?.cancel()
    take.microphone?.close()
    if take.recording { DictationTone.play(starting: false) }
    take.recording = false
    phase = .idle
    sending = false
  }

  /// The message changed. What this did not write itself ends it: it was edited or replaced.
  func changed(_ text: String) {
    if let take, !take.wrote.contains(text) { settle() }
  }

  private func announce(_ text: String) {
    guard let window = NSApp.keyWindow else { return }
    NSAccessibility.post(
      element: window, notification: .announcementRequested,
      userInfo: [
        .announcement: text, .priority: NSAccessibilityPriorityLevel.medium.rawValue,
      ])
  }

  #if DEBUG
    /// As if someone were speaking, for photographs.
    func debugShow(before: String, after: String, _ phase: Phase = .recording) {
      self.before = before
      self.after = after
      levels = (0..<60).map { abs(sin(Double($0) * 0.7) * sin(Double($0) * 0.13)) }
      self.phase = phase
    }
  #endif
}
