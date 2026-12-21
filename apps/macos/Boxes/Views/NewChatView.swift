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

  var body: some View {
    @Bindable var model = model
    VStack(spacing: 0) {
      PaneHeader { Spacer() }
      GeometryReader { geometry in
        VStack(spacing: 20) {
          Text("What should we work on?")
            .font(.app(20, .medium))
            .tracking(-0.3)
            .foregroundStyle(palette.foreground.color)

          VStack(alignment: .leading, spacing: 8) {
            VStack(spacing: 0) {
            if showsContext { contextStrip }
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
                .disabled(
                  model.creating
                    || model.draft.environment == nil
                    || model.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            }

            if let error = model.createError {
              Label(error, systemImage: "exclamationmark.circle")
                .font(.app(13))
                .foregroundStyle(palette.negative.color)
                .fixedSize(horizontal: false, vertical: true)
            } else if model.draft.environment != nil {
              selectedRepositories
            }
          }
        }
        .frame(maxWidth: Layout.column)
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.bottom, geometry.size.height * 0.12)
      }
      .settled(width: model.pageWidth)
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }

  private var showsContext: Bool { model.hasEnvironmentPicker }

  /// What the chat will work in, chosen in a strip that sits on top of the box.
  private var contextStrip: some View {
    HStack(spacing: 2) {
      EnvironmentPicker()
      Spacer()
    }
    .padding(.horizontal, 4)
    .frame(height: 34)
    .background(palette.muted.color, ignoresSafeAreaEdges: [])
    .padding(.horizontal, 8)
  }

  /// Repositories included in the selected environment.
  private var selectedRepositories: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        ForEach(Array(model.draft.repos.enumerated()), id: \.element.id) { index, repo in
          HStack(spacing: 6) {
            Image(systemName: index == 0 ? "folder.fill" : "folder").font(.system(size: 10))
            Text(repo.slug).font(.app(12))
          }
          .foregroundStyle(palette.mutedForeground.color)
          .padding(.horizontal, 6)
          .frame(height: 22)
          .background(palette.muted.color, ignoresSafeAreaEdges: [])
        }
      }
    }
  }
}
