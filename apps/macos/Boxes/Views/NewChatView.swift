import SwiftUI

/// The strip across the top of the main pane: the page's own header, and otherwise empty
/// space to drag the window by.
struct PaneHeader<Content: View>: View {
  var divider = false
  @ViewBuilder var content: () -> Content
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) { content() }
    // Clear of the logo and the sidebar button, which `BrandBar` draws over this corner.
    .padding(.leading, model.sidebarCollapsed ? Layout.brandWidth(model.titleInset) + 12 : 16)
    .padding(.trailing, 16)
    .frame(height: Layout.headerHeight)
    .frame(maxWidth: .infinity)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .windowHandle()
    .overlay(alignment: .bottom) {
      if divider { Rectangle().fill(palette.input.color).frame(height: 1) }
    }
  }
}

struct NewChatView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  /// Where the column ends, which is how much room there is under it.
  @State private var bottom: CGFloat = 0

  var body: some View {
    @Bindable var model = model
    VStack(spacing: 0) {
      PaneHeader {
        Spacer()
        ChangelogButton()
      }
      GeometryReader { geometry in
        VStack(spacing: 20) {
          Text("What should we work on?")
            .font(.app(20, .medium))
            .tracking(-0.3)
            .foregroundStyle(palette.foreground.color)

          VStack(alignment: .leading, spacing: 8) {
            VStack(spacing: 0) {
            ComposerBox(
              text: $model.draft.text,
              placeholder: "Do anything",
              focusToken: model.focusComposer,
              isEnabled: !model.creating,
              onSubmit: { Task { await model.createChat() } }
            ) {
              Spacer()
              if model.catalog?.taskModels != nil {
                ModelPicker(
                  read: { model.draftModel },
                  inChat: true,
                  disabled: model.creating,
                  onChange: { choice in
                    model.draft.selection = ModelSelection(choice)
                    model.createError = nil
                  },
                  isOpen: $model.modelPickerOpen
                )
              }
              SendButton(busy: model.creating) { Task { await model.createChat() } }
                .disabled(!model.canCreate)
            }
            }

            if let error = model.createError ?? model.draftProblem {
              Label(error, systemImage: "exclamationmark.circle")
                .font(.app(13))
                .foregroundStyle(palette.negative.color)
                .fixedSize(horizontal: false, vertical: true)
            }
            if model.hasProjectPicker { ProjectPicker() }
            NewChatNotes()
          }
        }
        .frame(maxWidth: Layout.column)
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("new-chat")).maxY } action: {
          bottom = $0
        }
        .overlay(alignment: .bottom) {
          NewChatSuggestions(room: geometry.size.height - bottom)
            .alignmentGuide(.bottom) { $0[.top] }
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.bottom, geometry.size.height * 0.12)
      }
      .coordinateSpace(.named("new-chat"))
      .settled(width: model.pageWidth)
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }
}
