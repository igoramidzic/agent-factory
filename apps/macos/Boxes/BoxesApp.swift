import SwiftUI

@main
struct BoxesApp: App {
  @State private var model = AppModel()

  init() {
    _ = Typeface.available
  }

  var body: some Scene {
    Window("Boxes", id: "main") {
      RootView()
        .environment(model)
    }
    .defaultSize(width: 1180, height: 780)
    .windowStyle(.hiddenTitleBar)
    .commands { AppCommands(model: model) }

    Settings {
      SettingsView()
        .environment(model)
    }
  }
}
