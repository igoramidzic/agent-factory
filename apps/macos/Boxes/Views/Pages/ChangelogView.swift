import SwiftUI

/// The latest changes to the app, in a window that can grow to show the list beside each one.
/// Follows the web app's `components/changelog.tsx`.
struct ChangelogView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let changelog = model.changelog
    let expanded = changelog.expanded
    let entry =
      ChangelogEntry.all.first { $0.id == changelog.selected }
      ?? (expanded ? ChangelogEntry.all.first : nil)
    GeometryReader { geometry in
      ZStack {
        Color.black.opacity(palette.isDark ? 0.45 : 0.2)
          .contentShape(Rectangle())
          .onTapGesture { if expanded { resize(false) } else { model.changelogOpen = false } }
        VStack(spacing: 0) {
          header(entry)
          Hairline()
          HStack(spacing: 0) {
            if expanded || entry == nil {
              list(current: entry?.id).frame(width: expanded ? 320 : nil)
            }
            if expanded { Rectangle().fill(palette.border.color).frame(width: 1) }
            if let entry { ChangelogDetail(entry: entry).id(entry.id) }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(
          width: min(geometry.size.width * 0.92, expanded ? 1280 : 512),
          height: expanded ? geometry.size.height * 0.9 : min(640, geometry.size.height - 80)
        )
        .floatingPanel(lifted: true)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .ignoresSafeArea()
    .accessibilityElement(children: .contain)
    .accessibilityLabel("What’s new")
  }

  private func resize(_ expanded: Bool) {
    withAnimation(.panel) { model.changelog.expanded = expanded }
  }

  private func header(_ entry: ChangelogEntry?) -> some View {
    HStack(spacing: 8) {
      if entry != nil && !model.changelog.expanded {
        Button {
          model.changelog.select(nil)
        } label: {
          Image(systemName: "arrow.left").font(.system(size: 13))
        }
        .buttonStyle(.icon(size: 28))
        .help("All updates")
        .accessibilityLabel("All updates")
      } else {
        Image(systemName: "shippingbox").font(.system(size: 15)).frame(width: 28)
      }
      Text("What’s new").font(.app(15, .semibold))
      Spacer()
      let expanded = model.changelog.expanded
      Button {
        resize(!expanded)
      } label: {
        Image(
          systemName: expanded
            ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
        )
        .font(.system(size: 11, weight: .medium))
      }
      .buttonStyle(.icon(size: 28))
      .help(expanded ? "Shrink" : "Expand")
      .accessibilityLabel(expanded ? "Shrink" : "Expand")
      Button {
        model.changelogOpen = false
      } label: {
        Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
      }
      .buttonStyle(.icon(size: 28))
      .help("Close")
      .accessibilityLabel("Close")
    }
    .foregroundStyle(palette.foreground.color)
    .padding(.horizontal, 12)
    .frame(height: 48)
  }

  private func list(current: String?) -> some View {
    let days = Dictionary(grouping: ChangelogEntry.all, by: \.date)
    return ScrollView {
      LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
        ForEach(days.keys.sorted(by: >), id: \.self) { day in
          Section {
            ForEach(days[day] ?? []) { ChangelogRow(entry: $0, current: $0.id == current) }
          } header: {
            VStack(alignment: .leading, spacing: 0) {
              Text(ChangelogDetail.day(day))
                .font(.app(13, .medium))
                .foregroundStyle(palette.mutedForeground.color)
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 8)
              Hairline()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.popover.color, ignoresSafeAreaEdges: [])
          }
        }
      }
      .padding(.bottom, 16)
    }
  }
}

private struct ChangelogRow: View {
  let entry: ChangelogEntry
  let current: Bool
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let lit = hovering || current
    Button {
      model.changelog.select(entry.id)
    } label: {
      HStack(alignment: .top, spacing: 12) {
        ChangelogIcon(name: entry.icon, size: 15)
          .foregroundStyle((lit ? palette.primaryForeground : palette.foreground).color)
          .frame(width: 36, height: 36)
          .background(
            lit ? palette.primary.color : palette.card.color, ignoresSafeAreaEdges: [])
          .overlay {
            Rectangle().strokeBorder(
              palette.foreground.color.opacity(lit ? 1 : 0.3), lineWidth: 1)
          }
        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(entry.title)
              .font(.app(14, .medium))
              .foregroundStyle(palette.foreground.color)
              .frame(maxWidth: .infinity, alignment: .leading)
            ChangelogKind(kind: entry.kind)
            if model.changelog.fresh.contains(entry.id) {
              Circle().fill(palette.positive.color).frame(width: 8, height: 8)
                .accessibilityLabel("Unread")
            }
          }
          Text(entry.summary)
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .lineLimit(2)
        }
        .multilineTextAlignment(.leading)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
      .background(
        current ? palette.muted.color : hovering ? palette.muted.color.opacity(0.6) : .clear,
        ignoresSafeAreaEdges: [])
      .overlay(alignment: .leading) {
        if current { Rectangle().fill(palette.foreground.color).frame(width: 3) }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .overlay(alignment: .bottom) { Hairline() }
  }
}

private struct ChangelogIcon: View {
  let name: String
  let size: CGFloat

  var body: some View {
    if name == "jira" {
      JiraLogo(size: size)
    } else {
      Image(systemName: name).font(.system(size: size))
    }
  }
}

private struct ChangelogKind: View {
  let kind: String
  @Environment(\.palette) private var palette

  var body: some View {
    let (label, icon) =
      switch kind {
      case "new": ("Feature", "sparkles")
      case "fixed": ("Bug fix", "ladybug")
      default: ("Improvement", "arrow.up")
      }
    Image(systemName: icon)
      .font(.system(size: 11))
      .foregroundStyle(palette.mutedForeground.color)
      .help(label)
      .accessibilityLabel(label)
  }
}

private struct ChangelogDetail: View {
  let entry: ChangelogEntry
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  static func day(_ date: String) -> String {
    // Midday, so no time zone moves it to another day.
    let day = Format.date(date + "T12:00:00.000Z")
    return day?.formatted(.dateTime.month(.wide).day()) ?? date
  }

  var body: some View {
    let all = ChangelogEntry.all
    let index = all.firstIndex(of: entry) ?? 0
    VStack(spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          ChangelogIcon(name: entry.icon, size: 24)
            .foregroundStyle(palette.foreground.color)
            .frame(width: 56, height: 56)
            .background(palette.card.color, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(palette.foreground.color, lineWidth: 2) }
            .padding(model.changelog.expanded ? 40 : 20)
            .frame(maxWidth: .infinity)
            .background { Dots() }
          Hairline()
          VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
              ChangelogKind(kind: entry.kind)
              Text(Self.day(entry.date))
            }
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            VStack(alignment: .leading, spacing: 6) {
              Text(entry.title)
                .font(.app(20, .semibold))
                .tracking(-0.3)
                .foregroundStyle(palette.foreground.color)
              Text(entry.summary)
                .font(.app(14))
                .foregroundStyle(palette.mutedForeground.color)
            }
            VStack(alignment: .leading, spacing: 8) {
              ForEach(entry.points, id: \.self) { point in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                  Rectangle().fill(palette.foreground.color).frame(width: 6, height: 6)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] + 2 }
                  Text(point)
                }
              }
            }
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            if let action = entry.action, model.leads(action) {
              Button {
                model.follow(action)
              } label: {
                HStack(spacing: 6) {
                  Text(action.label)
                  Image(systemName: "arrow.right").font(.system(size: 11, weight: .medium))
                }
              }
              .buttonStyle(.app(.primary, height: 32, fontSize: 14))
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          .padding(20)
          .padding(.vertical, model.changelog.expanded ? 12 : 0)
          .frame(maxWidth: 576, alignment: .leading)
          .frame(maxWidth: .infinity)
        }
      }
      Hairline()
      HStack {
        step("Newer", "arrow.left", to: index > 0 ? all[index - 1] : nil)
        Spacer()
        step("Older", "arrow.right", to: index + 1 < all.count ? all[index + 1] : nil, after: true)
      }
      .padding(12)
    }
  }

  private func step(
    _ title: String, _ icon: String, to other: ChangelogEntry?, after: Bool = false
  ) -> some View {
    Button {
      if let other { model.changelog.select(other.id) }
    } label: {
      HStack(spacing: 6) {
        if !after { Image(systemName: icon).font(.system(size: 11)) }
        Text(title)
        if after { Image(systemName: icon).font(.system(size: 11)) }
      }
    }
    .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
    .disabled(other == nil)
  }
}

/// A quiet pattern of dots behind an entry's icon.
private struct Dots: View {
  @Environment(\.palette) private var palette

  var body: some View {
    Canvas { context, size in
      let color = GraphicsContext.Shading.color(palette.foreground.color.opacity(0.16))
      for x in stride(from: 6, to: size.width, by: 12) {
        for y in stride(from: 6, to: size.height, by: 12) {
          context.fill(Path(ellipseIn: CGRect(x: x - 1, y: y - 1, width: 2, height: 2)), with: color)
        }
      }
    }
    .background(palette.muted.color, ignoresSafeAreaEdges: [])
  }
}

/// Opens the latest changes from the new chat page, and counts what has not been seen.
struct ChangelogButton: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let unseen = model.changelog.unseen.count
    Button {
      model.showChangelog()
    } label: {
      HStack(spacing: 6) {
        Image(systemName: "shippingbox").font(.system(size: 12))
        Text("What’s new")
        if unseen > 0 {
          Text("\(unseen)")
            .font(.app(11, .semibold))
            .monospacedDigit()
            .foregroundStyle(palette.background.color)
            .padding(.horizontal, 4)
            .frame(minWidth: 16, minHeight: 16)
            .background(palette.positive.color, ignoresSafeAreaEdges: [])
        }
      }
      .foregroundStyle(palette.mutedForeground.color)
    }
    .buttonStyle(.app(.outline, height: 28, fontSize: 13))
    .accessibilityLabel(unseen > 0 ? "What’s new, \(unseen) unread" : "What’s new")
  }
}
