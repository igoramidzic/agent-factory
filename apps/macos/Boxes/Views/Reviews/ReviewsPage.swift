import SwiftUI

struct ReviewsPage: View {
  /// The merge request shown. Nil lists them.
  let key: ReviewKey?
  var body: some View { PageShell(title: "Reviews") { EmptyNote(title: "No reviews") } }
}
