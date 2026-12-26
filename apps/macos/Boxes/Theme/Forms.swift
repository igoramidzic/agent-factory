import SwiftUI

// The web app's form controls, dialogs and page layout, square like everything else.

private struct FieldFace: ViewModifier {
  var focused = false
  var invalid = false
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled

  func body(content: Content) -> some View {
    content
      .background(
        palette.isDark ? palette.input.color.opacity(0.3) : .clear, ignoresSafeAreaEdges: [])
      .overlay {
        Rectangle().strokeBorder(
          (invalid ? palette.negative : focused ? palette.ring : palette.input).color, lineWidth: 1)
      }
      .opacity(isEnabled ? 1 : 0.5)
  }
}

/// One line of text in a box.
struct TextBox: View {
  let placeholder: String
  @Binding var text: String
  var mono = false
  var secure = false
  var invalid = false
  /// More is cut off as it is typed.
  var limit: Int?
  var height: CGFloat = 32
  /// Takes the keyboard as soon as it is there.
  var autofocus = false
  var onSubmit: () -> Void = {}
  @Environment(\.palette) private var palette
  @FocusState private var focused: Bool

  var body: some View {
    Group {
      if secure {
        SecureField("", text: $text, prompt: prompt)
      } else {
        TextField("", text: $text, prompt: prompt)
      }
    }
    .textFieldStyle(.plain)
    .labelsHidden()
    .accessibilityLabel(placeholder)
    .font(mono ? .mono(13) : .app(14))
    .foregroundStyle(palette.foreground.color)
    .focused($focused)
    .onSubmit(onSubmit)
    .padding(.horizontal, 10)
    .frame(height: height)
    .modifier(FieldFace(focused: focused, invalid: invalid))
    .contentShape(Rectangle())
    .onTapGesture { focused = true }
    .onChange(of: text) {
      if let limit, text.count > limit { text = String(text.prefix(limit)) }
    }
    .onAppear {
      // After the message box has given the keyboard up.
      if autofocus { DispatchQueue.main.async { focused = true } }
    }
  }

  private var prompt: Text {
    Text(placeholder).foregroundStyle(palette.mutedForeground.color.opacity(0.7))
  }
}

/// Several lines of text in a box that grows with them, up to `maxLines`.
struct TextArea: View {
  let placeholder: String
  @Binding var text: String
  var mono = false
  var invalid = false
  var limit: Int?
  var minLines = 3
  var maxLines = 14
  var autofocus = false
  @Environment(\.palette) private var palette
  @FocusState private var focused: Bool

  var body: some View {
    TextField(
      "", text: $text,
      prompt: Text(placeholder).foregroundStyle(palette.mutedForeground.color.opacity(0.7)),
      axis: .vertical
    )
    .textFieldStyle(.plain)
    .labelsHidden()
    .accessibilityLabel(placeholder)
    .lineLimit(minLines...max(minLines, maxLines))
    .font(mono ? .mono(13) : .app(14))
    .lineSpacing(3)
    .foregroundStyle(palette.foreground.color)
    .focused($focused)
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .frame(maxWidth: .infinity, alignment: .topLeading)
    .modifier(FieldFace(focused: focused, invalid: invalid))
    .contentShape(Rectangle())
    .onTapGesture { focused = true }
    .onChange(of: text) {
      if let limit, text.count > limit { text = String(text.prefix(limit)) }
    }
    .onAppear { if autofocus { DispatchQueue.main.async { focused = true } } }
  }
}

/// A labelled control, with a line of help or what is wrong with it below.
struct Field<Content: View>: View {
  let label: String
  var hint: String?
  var error: String?
  @ViewBuilder var content: () -> Content
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(label).font(.app(13, .medium)).foregroundStyle(palette.foreground.color)
      content()
      if let error {
        Text(error).font(.app(12)).foregroundStyle(palette.negative.color)
      } else if let hint {
        Text(hint).font(.app(12)).foregroundStyle(palette.mutedForeground.color)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}

/// The web app's square switch.
struct SquareSwitch: View {
  let label: String
  let isOn: Bool
  let onChange: (Bool) -> Void
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button {
      onChange(!isOn)
    } label: {
      Rectangle()
        .fill((isOn ? palette.primary : palette.muted).color)
        .overlay {
          Rectangle().strokeBorder((isOn ? palette.primary : palette.input).color, lineWidth: 1)
        }
        .overlay(alignment: isOn ? .trailing : .leading) {
          Rectangle()
            .fill((isOn ? palette.primaryForeground : palette.mutedForeground).color)
            .frame(width: 14, height: 14)
            .padding(3)
        }
        .frame(width: 36, height: 20)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .opacity(isEnabled ? 1 : 0.5)
    .animation(.quick, value: isOn)
    .accessibilityLabel(label)
    .accessibilityValue(isOn ? "On" : "Off")
    .accessibilityAddTraits(.isToggle)
  }
}

/// A square tick box, on its own or with what it is for beside it.
struct CheckBox: View {
  let checked: Bool
  @Environment(\.palette) private var palette

  var body: some View {
    Rectangle()
      .fill(checked ? palette.primary.color : .clear)
      .overlay {
        Rectangle().strokeBorder((checked ? palette.primary : palette.input).color, lineWidth: 1)
      }
      .overlay {
        if checked {
          Image(systemName: "checkmark")
            .font(.system(size: 8, weight: .bold))
            .foregroundStyle(palette.primaryForeground.color)
        }
      }
      .frame(width: 14, height: 14)
  }
}

/// A button that shows the current choice and opens a menu of the others.
struct SelectMenu: View {
  let id: String
  let title: String
  var icon: String?
  var width: CGFloat?
  var height: CGFloat = 32
  let entries: @MainActor () -> [MenuEntry]
  @Environment(\.palette) private var palette

  var body: some View {
    MenuButton(id: id, width: width, matchWidth: width == nil, entries: entries) { open in
      HStack(spacing: 8) {
        if let icon { Image(systemName: icon).font(.system(size: 12)) }
        Text(title).font(.app(14)).lineLimit(1).truncationMode(.middle)
        Spacer(minLength: 4)
        Image(systemName: "chevron.down").font(.system(size: 9, weight: .medium)).opacity(0.7)
      }
      .foregroundStyle(palette.foreground.color)
      .padding(.horizontal, 10)
      .frame(height: height)
      .modifier(FieldFace(focused: open))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

/// Something that went wrong, with a way to try again where there is one.
struct Problems: View {
  let message: String
  var retry: (() -> Void)?
  @Environment(\.palette) private var palette

  init(_ message: String, retry: (() -> Void)? = nil) {
    self.message = message
    self.retry = retry
  }

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: "exclamationmark.circle").font(.system(size: 12))
      Text(message)
        .font(.app(13))
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
      if let retry {
        Button("Try again", action: retry)
          .buttonStyle(.app(.outline, height: 24, padding: 8, fontSize: 12))
      }
    }
    .foregroundStyle(palette.negative.color)
  }
}

/// A quiet line where a list has nothing in it yet.
struct EmptyNote: View {
  let title: String
  var detail: String?
  var icon: String?
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(spacing: 6) {
      if let icon {
        Image(systemName: icon)
          .font(.system(size: 18))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(.bottom, 4)
      }
      Text(title).font(.app(14, .medium)).foregroundStyle(palette.foreground.color)
      if let detail {
        Text(detail)
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(maxWidth: 420)
    .frame(maxWidth: .infinity)
    .padding(.vertical, 40)
  }
}

/// A line that says something is on its way.
struct LoadingNote: View {
  let title: String
  @Environment(\.palette) private var palette

  init(_ title: String) { self.title = title }

  var body: some View {
    HStack(spacing: 8) {
      Spinner(size: 12)
      Text(title).font(.app(13))
    }
    .foregroundStyle(palette.mutedForeground.color)
    .frame(maxWidth: .infinity)
    .padding(.vertical, 32)
  }
}

/// A dialog over the dimmed page. A click outside or Escape closes it unless `locked`.
///
/// Show it from `RootView`, with its state on `AppModel`, so that it covers the whole window.
struct DialogShell<Content: View, Footer: View>: View {
  let title: String
  var description: String?
  var width: CGFloat = 480
  /// Something is being saved, so it stays until that is over.
  var locked = false
  let close: () -> Void
  @ViewBuilder var content: () -> Content
  @ViewBuilder var footer: () -> Footer
  @Environment(\.palette) private var palette

  var body: some View {
    GeometryReader { geometry in
      let top = min(128, max(16, (geometry.size.height - 768) / 3))
      ZStack(alignment: .top) {
        Color.black.opacity(palette.isDark ? 0.45 : 0.2)
          .contentShape(Rectangle())
          .onTapGesture { if !locked { close() } }
        VStack(alignment: .leading, spacing: 16) {
          VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.app(16, .medium)).foregroundStyle(palette.foreground.color)
            if let description {
              Text(description)
                .font(.app(13))
                .foregroundStyle(palette.mutedForeground.color)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          .padding(.trailing, 32)
          .padding(.horizontal, 16)
          ViewThatFits(in: .vertical) {
            content().padding(.horizontal, 16)
            ScrollView { content().padding(.horizontal, 16).padding(.vertical, 1) }
          }
          HStack(spacing: 8) {
            Spacer(minLength: 0)
            footer()
          }
          .padding(.horizontal, 16)
        }
        .padding(.vertical, 16)
        .frame(width: min(width, geometry.size.width - 32))
        .overlay(alignment: .topTrailing) {
          Button(action: close) {
            Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
          }
          .buttonStyle(.icon(size: 28))
          .padding(8)
          .disabled(locked)
          .help("Close")
          .accessibilityLabel("Close")
        }
        .floatingPanel(lifted: true)
        .frame(
          maxHeight: max(120, geometry.size.height - top - 16), alignment: .top)
        .padding(.top, top)
        .frame(maxWidth: .infinity)
      }
    }
    .ignoresSafeArea()
  }
}

/// A page beside the sidebar: its name, what it is for, what can be done on it, and a column of
/// content that scrolls.
struct PageShell<Actions: View, Content: View>: View {
  let title: String
  var description: String?
  var width: CGFloat = 1024
  @ViewBuilder var actions: () -> Actions
  @ViewBuilder var content: () -> Content
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(spacing: 0) {
      PaneHeader { Spacer() }
      ScrollView {
        VStack(alignment: .leading, spacing: 24) {
          HStack(alignment: .bottom, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
              Text(title)
                .font(.app(20, .semibold))
                .tracking(-0.3)
                .foregroundStyle(palette.foreground.color)
              if let description {
                Text(description)
                  .font(.app(13))
                  .foregroundStyle(palette.mutedForeground.color)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            Spacer(minLength: 0)
            HStack(spacing: 8) { actions() }
          }
          content()
        }
        .frame(maxWidth: width, alignment: .leading)
        .padding(.horizontal, 24)
        .padding(.top, 8)
        .padding(.bottom, 48)
        .frame(maxWidth: .infinity)
      }
      .settled(width: model.pageWidth)
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }
}

extension PageShell where Actions == EmptyView {
  init(
    title: String, description: String? = nil, width: CGFloat = 1024,
    @ViewBuilder content: @escaping () -> Content
  ) {
    self.init(
      title: title, description: description, width: width, actions: { EmptyView() },
      content: content)
  }
}
