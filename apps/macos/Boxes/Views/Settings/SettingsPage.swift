import SwiftUI

struct SettingsPage: View {
  let section: AppModel.SettingsSection
  var body: some View { PageShell(title: section.title) { EmptyNote(title: section.title) } }
}
