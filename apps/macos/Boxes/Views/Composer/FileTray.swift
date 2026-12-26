import AppKit
import SwiftUI
import UniformTypeIdentifiers

// The files that go with a message: choosing them, their cards, and dropping them on the page.
// Follows the web app's `components/chat-files.tsx`.

/// Opens the panel to choose files.
struct FileButton: View {
  let files: ChatFiles
  let disabled: Bool

  var body: some View {
    Button {
      let panel = NSOpenPanel()
      panel.allowsMultipleSelection = true
      panel.canChooseDirectories = false
      let files = files
      let take = { (answer: NSApplication.ModalResponse) in
        if answer == .OK { files.add(panel.urls.map { PickedFile($0) }) }
      }
      if let window = NSApp.keyWindow {
        panel.beginSheetModal(for: window, completionHandler: take)
      } else {
        panel.begin(completionHandler: take)
      }
    } label: {
      Image(systemName: "plus").font(.system(size: 14, weight: .medium))
    }
    .buttonStyle(.icon(size: 28))
    .disabled(disabled)
    .help("Attach files, images or long text. Uploads start immediately.")
    .accessibilityLabel("Attach files")
  }
}

/// The cards over the text, and what is wrong with them.
struct FileTray: View {
  let files: ChatFiles
  let disabled: Bool
  /// The move of a pasted text into the message, or nothing when it will not fit.
  let move: (ChatFiles.Entry) -> (() -> Void)?
  @Environment(\.palette) private var palette

  var body: some View {
    let problem = files.problem
    if !files.isEmpty || problem != nil {
      VStack(alignment: .leading, spacing: 6) {
        if !files.isEmpty {
          ScrollView(.horizontal) {
            HStack(spacing: 8) {
              ForEach(files.entries) { entry in
                EntryCard(files: files, entry: entry, disabled: disabled, move: move(entry))
              }
            }
          }
          .scrollIndicators(.automatic)
          .accessibilityElement(children: .contain)
          .accessibilityLabel("Attachments")
        }
        if let problem {
          HStack(spacing: 6) {
            Text(problem)
              .font(.app(13))
              .foregroundStyle(palette.negative.color)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if files.canRetry {
              Button("Retry upload") { files.retry() }
                .buttonStyle(.app(.outline, height: 24, padding: 8, fontSize: 13))
                .disabled(disabled)
            }
            if files.overflow {
              Button {
                files.dismiss()
              } label: {
                Image(systemName: "xmark").font(.system(size: 9, weight: .semibold))
              }
              .buttonStyle(.icon(size: 24))
              .help("Dismiss file warning")
              .accessibilityLabel("Dismiss file warning")
            }
          }
          .padding(.horizontal, 4)
        }
      }
      .padding(.horizontal, 8)
      .padding(.top, 8)
    }
  }
}

/// One file of the message being written.
private struct EntryCard: View {
  let files: ChatFiles
  let entry: ChatFiles.Entry
  let disabled: Bool
  let move: (() -> Void)?
  @Environment(\.palette) private var palette
  @State private var hovering = false

  private var done: Bool { if case .ready = entry.state { true } else { false } }

  var body: some View {
    let name = entry.name
    let uploading = entry.state == .uploading
    let settled = done || entry.error != nil
    ChatFileCard(name: name, file: entry.file, error: entry.error != nil)
      .overlay(alignment: .bottomLeading) {
        if uploading {
          HStack(spacing: 4) {
            Spinner(size: 10)
            Text("Uploading…").font(.app(12))
          }
          .foregroundStyle(palette.foreground.color)
          .padding(.horizontal, 8)
          .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
          .background(palette.background.color.opacity(0.9), ignoresSafeAreaEdges: [])
          .padding(.horizontal, 1)
          .padding(.bottom, ChatFileCard.nameHeight)
          .allowsHitTesting(false)
        }
      }
      .overlay(alignment: .topTrailing) {
        HStack(spacing: 4) {
          if entry.pasted, entry.file?.text != nil {
            corner(
              "character.cursor.ibeam", label: "Move \(name) into the message",
              help: move == nil ? "Too long to fit in the message" : "Edit in message"
            ) {
              move?()
            }
            .disabled(disabled || move == nil)
            .opacity(hovering ? 1 : 0)
          }
          let action = (settled ? "Remove " : "Cancel ") + name
          corner("xmark", label: action, help: action) { files.remove(entry.id) }
            .disabled(disabled && !uploading)
            // Always there while there is something to stop or to put right.
            .opacity(hovering || !done ? 1 : 0)
        }
        .padding(4)
      }
      .onHover { hovering = $0 }
  }

  private func corner(
    _ icon: String, label: String, help: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Image(systemName: icon).font(.system(size: 9, weight: .semibold))
    }
    .buttonStyle(.icon(.ghost, size: 22))
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1).allowsHitTesting(false) }
    .help(help)
    .accessibilityLabel(label)
  }
}

/// A file as a small card: a picture, a PDF's first page or the first lines of a text, over its
/// name. A click shows more of it. The same card stands in the message box and in the chat.
struct ChatFileCard: View {
  let name: String
  var file: ChatFile?
  var error = false
  /// It went with a message already.
  var sent = false
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  static let size: CGFloat = 112
  static let nameHeight: CGFloat = 28

  var body: some View {
    Button {
      if let file { model.filePreview = FilePreview(file: file, sent: sent) }
    } label: {
      VStack(spacing: 0) {
        picture
          .frame(width: Self.size, height: Self.size - Self.nameHeight)
          .clipped()
        HStack(spacing: 5) {
          let kind = Self.kind(name, file)
          Image(systemName: kind.icon)
            .font(.system(size: 11))
            .foregroundStyle((kind.color(palette)).color)
          Text(name)
            .font(.app(12, .medium))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.tail)
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 8)
        .frame(width: Self.size, height: Self.nameHeight)
      }
      .background(
        (hovering && file != nil ? palette.accent : palette.popover).color,
        ignoresSafeAreaEdges: []
      )
      .overlay {
        Rectangle().strokeBorder(
          error ? palette.negative.color.opacity(0.6) : palette.tint(palette.isDark ? 0.15 : 0.1),
          lineWidth: 1)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(file == nil)
    .onHover { hovering = $0 }
    .help(name)
    .accessibilityLabel("Preview " + name)
  }

  @ViewBuilder
  private var picture: some View {
    if let png = file?.png ?? file?.firstPagePng {
      Base64Picture(png: png) { image in
        // A page is read from its top, a photo from its middle.
        image.resizable().scaledToFill()
          .frame(
            width: Self.size, height: Self.size - Self.nameHeight,
            alignment: file?.png == nil ? .top : .center)
      }
      .background(palette.muted.color, ignoresSafeAreaEdges: [])
    } else if let text = file?.text {
      Text(String(text.drop(while: \.isWhitespace).prefix(180)))
        .font(.app(9))
        .lineSpacing(2)
        .lineLimit(5)
        .foregroundStyle(palette.mutedForeground.color)
        .padding(8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(palette.muted.color.opacity(0.6), ignoresSafeAreaEdges: [])
    } else {
      ZStack {
        palette.muted.color
        if error {
          Text("Can't attach").font(.app(12)).foregroundStyle(palette.negative.color)
        } else {
          Spinner(size: 14)
            .foregroundStyle(palette.mutedForeground.color)
            .accessibilityLabel("Reading file")
        }
      }
    }
  }

  private static func kind(_ name: String, _ file: ChatFile?) -> (
    icon: String, color: (Palette) -> RGB
  ) {
    if file?.kind == "image" { return ("photo", { _ in RGB(hex: 0xff4fa3) }) }
    switch (name as NSString).pathExtension.lowercased() {
    case "csv", "tsv": return ("tablecells", { $0.positive })
    case "pdf": return ("doc.text", { $0.negative })
    case "ts", "tsx", "js", "jsx", "py", "rs", "go", "html", "css", "xml", "json", "yaml", "yml",
      "sh":
      return ("chevron.left.forwardslash.chevron.right", { $0.warning })
    default: return ("doc.text", { $0.info })
    }
  }
}

/// A picture as it comes from the server. Decoded once, not each time it is drawn.
private struct Base64Picture<Content: View>: View {
  let png: String
  @ViewBuilder let content: (Image) -> Content
  @State private var image: NSImage?

  var body: some View {
    ZStack {
      if let image { content(Image(nsImage: image)) } else { Color.clear }
    }
    .task(id: png) {
      let png = png
      let data = await Task.detached { Data(base64Encoded: png) }.value
      if !Task.isCancelled { image = data.flatMap(NSImage.init(data:)) }
    }
  }
}

// MARK: - Files of a message

/// The files that went with a message, read when they come near the screen. Their place is kept
/// from the start, so the conversation does not move when they arrive.
struct SentFiles: View {
  let files: MessageFiles
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var loaded: [ChatFile]?
  @State private var gone = false
  @State private var failed = false
  @State private var attempt = 0

  var body: some View {
    Group {
      if gone {
        Text("Attachment preview unavailable")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
      } else if failed {
        Button("Retry attachment previews") {
          failed = false
          attempt += 1
        }
        .buttonStyle(.app(.outline, height: 28, fontSize: 13))
      } else {
        FileRow(count: files.count) { index in
          if let loaded, loaded.indices.contains(index) {
            ChatFileCard(name: loaded[index].name, file: loaded[index], sent: true)
          } else {
            palette.muted.color
              .frame(width: ChatFileCard.size, height: ChatFileCard.size)
          }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Sent attachments")
      }
    }
    .task(id: attempt) {
      guard loaded == nil else { return }
      do {
        loaded = try await model.client.messageFiles(files.taskId, seq: files.seq)
      } catch {
        if isCancellation(error) { return }
        if (error as? APIError)?.status == 404 { gone = true } else { failed = true }
      }
    }
  }
}

/// The files of a message that is still on its way.
struct EchoFiles: View {
  let files: [ChatFile]

  var body: some View {
    FileRow(count: files.count) { index in
      ChatFileCard(name: files[index].name, file: files[index], sent: true)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Sent attachments")
  }
}

/// Cards from the right, on as many lines as they need.
private struct FileRow<Card: View>: View {
  let count: Int
  @ViewBuilder let card: (Int) -> Card

  var body: some View {
    TrailingFlow(spacing: 8) {
      ForEach(0..<count, id: \.self) { card($0) }
    }
  }
}

private struct TrailingFlow: SwiftUI.Layout {
  let spacing: CGFloat

  private func lines(_ width: CGFloat, _ subviews: Subviews) -> [[Int]] {
    var lines: [[Int]] = [[]]
    var used: CGFloat = 0
    for index in subviews.indices {
      let size = subviews[index].sizeThatFits(.unspecified).width
      if used > 0, used + spacing + size > width {
        lines.append([])
        used = 0
      }
      used += (used > 0 ? spacing : 0) + size
      lines[lines.count - 1].append(index)
    }
    return lines.filter { !$0.isEmpty }
  }

  private func size(_ line: [Int], _ subviews: Subviews) -> CGSize {
    line.reduce(CGSize(width: spacing * CGFloat(line.count - 1), height: 0)) { sum, index in
      let size = subviews[index].sizeThatFits(.unspecified)
      return CGSize(width: sum.width + size.width, height: max(sum.height, size.height))
    }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let sizes = lines(proposal.width ?? .infinity, subviews).map { size($0, subviews) }
    return CGSize(
      width: sizes.map(\.width).max() ?? 0,
      height: sizes.reduce(0) { $0 + $1.height } + spacing * CGFloat(max(0, sizes.count - 1)))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var y = bounds.minY
    for line in lines(bounds.width, subviews) {
      let size = size(line, subviews)
      var x = bounds.maxX - size.width
      for index in line {
        subviews[index].place(at: CGPoint(x: x, y: y), proposal: .unspecified)
        x += subviews[index].sizeThatFits(.unspecified).width + spacing
      }
      y += size.height + spacing
    }
  }
}

// MARK: - Preview

/// A file being looked at. `AppModel` holds it and `RootView` shows it, over the whole window.
struct FilePreview: Identifiable {
  let id = UUID()
  var file: ChatFile
  var sent = false
}

struct FilePreviewView: View {
  let preview: FilePreview
  let close: () -> Void
  @Environment(\.palette) private var palette
  @State private var page = true

  var body: some View {
    let file = preview.file
    let kind =
      file.kind == "image" ? "Image" : file.firstPagePng == nil ? "Text" : "Extracted text"
    DialogShell(
      title: file.name,
      description: kind
        + (preview.sent ? " attached to this message" : " shared with the model when you send"),
      width: 672, close: close
    ) {
      VStack(alignment: .leading, spacing: 8) {
        if let png = file.png {
          picture(png, name: file.name)
        } else if let png = file.firstPagePng {
          HStack(spacing: 0) {
            tab("First page", selected: page) { page = true }
            tab("Extracted text", selected: !page) { page = false }
          }
          .padding(3)
          .background(palette.muted.color, ignoresSafeAreaEdges: [])
          .accessibilityElement(children: .contain)
          .accessibilityLabel("PDF preview")
          if page {
            picture(png, name: "Page 1 of " + file.name)
              .padding(8)
              .background(palette.muted.color, ignoresSafeAreaEdges: [])
          } else {
            text(file.text ?? "")
          }
        } else {
          text(file.text ?? "")
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    } footer: {
      EmptyView()
    }
  }

  private func picture(_ png: String, name: String) -> some View {
    Base64Picture(png: png) { $0.resizable().scaledToFit() }
      .frame(maxWidth: .infinity)
      .frame(height: 420)
      .accessibilityLabel(name)
  }

  private func text(_ text: String) -> some View {
    ScrollView {
      Text(text)
        .font(.mono(13))
        .foregroundStyle(palette.foreground.color)
        .textSelection(.enabled)
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .frame(maxHeight: 460)
    .fixedSize(horizontal: false, vertical: text.utf16.count < 400)
    .background(palette.muted.color, ignoresSafeAreaEdges: [])
  }

  private func tab(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .font(.app(13, .medium))
        .foregroundStyle((selected ? palette.foreground : palette.mutedForeground).color)
        .padding(.horizontal, 8)
        .frame(height: 24)
        .background(selected ? palette.background.color : .clear, ignoresSafeAreaEdges: [])
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

// MARK: - Dropping

extension View {
  /// Takes files dropped anywhere on this page, and says so while they are held over it.
  func fileDrop(_ files: ChatFiles) -> some View { modifier(FileDrop(files: files)) }
}

private struct FileDrop: ViewModifier {
  let files: ChatFiles
  @Environment(\.palette) private var palette

  func body(content: Content) -> some View {
    content
      .onDrop(of: [.fileURL, .image], delegate: Target(files: files))
      .overlay {
        if files.dropping, files.accepts {
          VStack(spacing: 8) {
            Image(systemName: "arrow.up.doc").font(.system(size: 24))
            Text("Drop files to attach").font(.app(16, .medium))
            Text("Uploads start when you drop the files.")
              .font(.app(13))
              .foregroundStyle(palette.mutedForeground.color)
          }
          .foregroundStyle(palette.foreground.color)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(palette.background.color.opacity(0.92), ignoresSafeAreaEdges: [])
          .overlay {
            Rectangle().strokeBorder(
              palette.ring.color, style: StrokeStyle(lineWidth: 2, dash: [6, 5]))
          }
          .padding(8)
          .allowsHitTesting(false)
          .transition(.opacity)
        }
      }
  }

  private struct Target: DropDelegate {
    let files: ChatFiles

    func validateDrop(info: DropInfo) -> Bool { files.accepts }
    func dropEntered(info: DropInfo) { files.dropping = true }
    func dropExited(info: DropInfo) { files.dropping = false }
    func dropUpdated(info: DropInfo) -> DropProposal? {
      DropProposal(operation: files.accepts ? .copy : .forbidden)
    }

    func performDrop(info: DropInfo) -> Bool {
      files.dropping = false
      guard files.accepts else { return false }
      let files = files
      let providers = info.itemProviders(for: [.fileURL, .image])
      Task { @MainActor in
        var picked: [PickedFile] = []
        for provider in providers {
          if let file = await Self.file(provider) { picked.append(file) }
        }
        files.add(picked)
      }
      return true
    }

    private static func file(_ provider: NSItemProvider) async -> PickedFile? {
      if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
        return await withCheckedContinuation { done in
          _ = provider.loadObject(ofClass: URL.self) { url, _ in
            done.resume(returning: url.map { PickedFile($0) })
          }
        }
      }
      let suggested = provider.suggestedName ?? "image"
      let name = (suggested as NSString).pathExtension.isEmpty ? suggested + ".png" : suggested
      return await withCheckedContinuation { done in
        _ = provider.loadDataRepresentation(for: .image) { data, _ in
          done.resume(returning: data.map { PickedFile(name: name, data: $0) })
        }
      }
    }
  }
}
