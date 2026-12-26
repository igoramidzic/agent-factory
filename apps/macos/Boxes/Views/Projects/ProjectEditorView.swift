import SwiftUI

struct ProjectEditorView: View {
  let editor: ProjectEditor
  @Environment(AppModel.self) private var model
  var body: some View {
    DialogShell(title: "Project", close: { model.projectEditor = nil }) {
    } footer: {
    }
  }
}
