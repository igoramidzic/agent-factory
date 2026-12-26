import SwiftUI

struct ChangelogView: View {
  @Environment(AppModel.self) private var model
  var body: some View {
    DialogShell(title: "What's new", close: { model.changelogOpen = false }) {
    } footer: {
    }
  }
}
