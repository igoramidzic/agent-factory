import AppKit
import UserNotifications

/// Tells the reader that a chat of theirs is done or failed, after the web app's `lib/notify.ts`
/// and `hooks/use-task-notifications.ts`: a notification while the app is behind others, and a
/// notice in the window for another chat that failed. Being done is quiet there, since the
/// sidebar marks the chat unread.
@MainActor
final class TaskNotices: NSObject, UNUserNotificationCenterDelegate {
  static let shared = TaskNotices()
  private weak var model: AppModel?

  /// From the start, so that a notification that launches the app opens its chat too.
  func start(_ model: AppModel) {
    guard !Storage.scripted else { return }
    self.model = model
    UNUserNotificationCenter.current().delegate = self
  }

  /// Only a change seen while the app runs is news. A sub-agent's are told in the chat that
  /// started it, so they never are.
  static func tell(_ task: TaskDto, previous: TaskDto, in model: AppModel) {
    let failed = task.status == "failed"
    guard task.agent == nil, task.status != previous.status, failed || task.status == "completed"
    else { return }
    if failed, model.route != .chat(task.id), NSApp.occlusionState.contains(.visible) {
      model.toast("A task failed: \(task.title)", isError: true, actionTitle: "Open") {
        [weak model] in model?.open(task.id)
      }
    }
    guard model.notificationsEnabled, !NSApp.isActive else { return }
    let content = UNMutableNotificationContent()
    content.title =
      failed
      ? "A task failed" : task.planReady == true ? "A plan is ready for review" : "A task is done"
    content.body = task.title
    content.userInfo = ["chat": task.id]
    // One for each chat: a newer one replaces the older.
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: task.id, content: content, trigger: nil))
  }

  /// Whether macOS lets the app show them. Nil until it was asked.
  static func allowed() async -> Bool? {
    switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
    case .notDetermined: nil
    case .denied: false
    default: true
    }
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    guard let chat = response.notification.request.content.userInfo["chat"] as? String else {
      return
    }
    await MainActor.run {
      NSApp.activate()
      model?.open(chat)
    }
  }
}
