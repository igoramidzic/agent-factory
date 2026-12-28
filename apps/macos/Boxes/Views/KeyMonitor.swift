import AppKit

/// Hears the window's key presses for as long as a view needs them.
@MainActor
final class KeyMonitor {
  /// Says whether the press was for it, and it then goes no further. It must not hold on to the
  /// monitor: with it, both would stay for good.
  var handle: (NSEvent) -> Bool = { _ in false }
  private var monitor: Any?

  func start() {
    guard monitor == nil else { return }
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      MainActor.assumeIsolated { self?.handle(event) == true } ? nil : event
    }
  }

  func stop() {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
  }
}
