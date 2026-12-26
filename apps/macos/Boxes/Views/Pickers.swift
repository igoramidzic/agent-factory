import SwiftUI

/// The search field across the top of a picker.
struct PickerSearch: View {
  let prompt: String
  @Binding var text: String
  var onSubmit: (() -> Void)?
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 12))
        .foregroundStyle(palette.mutedForeground.color)
      // Takes the keyboard from the message box as soon as the popover is up.
      FocusField(text: $text, placeholder: prompt, palette: palette, onSubmit: onSubmit)
    }
    .padding(.horizontal, 12)
    .frame(height: 40)
  }
}

struct PickerHeading: View {
  let title: String
  @Environment(\.palette) private var palette

  var body: some View {
    Text(title)
      .font(.app(12, .medium))
      .foregroundStyle(palette.mutedForeground.color)
      .padding(.horizontal, 12)
      .padding(.top, 8)
      .padding(.bottom, 4)
  }
}

struct PickerRow: View {
  let icon: String?
  let title: String
  var detail: String?
  /// `nil` draws no tick box: the row is a plain choice.
  var checked: Bool?
  var selected = false
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        if let checked {
          ZStack {
            Rectangle()
              .fill(checked ? palette.primary.color : .clear)
              .overlay { Rectangle().strokeBorder((checked ? palette.primary : palette.input).color, lineWidth: 1) }
            if checked {
              Image(systemName: "checkmark")
                .font(.system(size: 8, weight: .bold))
                .foregroundStyle(palette.primaryForeground.color)
            }
          }
          .frame(width: 14, height: 14)
        }
        if let icon {
          Image(systemName: icon)
            .font(.system(size: 12))
            .frame(width: 16)
            .foregroundStyle(palette.mutedForeground.color)
        }
        VStack(alignment: .leading, spacing: 1) {
          Text(title)
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.middle)
          if let detail {
            Text(detail)
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
              .lineLimit(1)
              .truncationMode(.tail)
          }
        }
        Spacer(minLength: 8)
        if selected {
          Image(systemName: "checkmark")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(palette.foreground.color)
        }
      }
      .padding(.horizontal, 12)
      .frame(minHeight: detail == nil ? 32 : 44)
      .background(hovering ? palette.accent.color : .clear, ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
  }
}
