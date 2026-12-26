import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// One document in the panel, with its versions, its source and ways to take it elsewhere.
/// Follows the web app's `documents.tsx`.
struct DocumentPanel: View {
  let chat: ChatModel
  let id: String

  var body: some View {
    // Its tab is only there while the chat has the document.
    if let document = chat.documents.first(where: { $0.id == id }) {
      DocumentReader(chat: chat, document: document)
    }
  }
}

private struct DocumentReader: View {
  let chat: ChatModel
  /// At its latest version.
  let document: WrittenDocument
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var source = false
  /// What was there before stays in view while the next version arrives.
  @State private var last: DocumentContent?

  private var latest: Int { document.ref.version }
  private var shown: Int { min(chat.panel.versions[document.id] ?? latest, latest) }
  private var kind: DocumentKind { document.ref.kind }

  private var key: DocumentShelf.Key {
    DocumentShelf.Key(
      id: document.id, version: shown, saved: shown == latest ? document.saved : 0)
  }

  var body: some View {
    let shelf = chat.panel.documents
    let page = shelf.pages[key]
    VStack(spacing: 0) {
      toolbar(page)
      Group {
        let error = page == nil ? shelf.errors[key] : nil
        if let content = page ?? last, error == nil {
          if source {
            ReadingText(content: .init(text: content.content, palette: palette))
          } else {
            preview(content)
          }
        } else if let error {
          PanelProblem(message: error)
            .padding(12)
            .frame(maxHeight: .infinity, alignment: .top)
        } else {
          Text("Loading document…")
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .task(id: key) { await shelf.read(key, in: chat) }
    .onChange(of: page, initial: true) { if let page { last = page } }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(page?.title ?? document.ref.title)
  }

  @ViewBuilder
  private func preview(_ content: DocumentContent) -> some View {
    switch kind {
    case .markdown:
      DocumentPage(
        content: content.content,
        writing: chat.isLive && shown == latest && document.ref.pending ?? 0 > 0)
    case .html:
      SandboxedPage(
        html: DocumentText.pageFrame(content.content, title: content.title), scripts: true
      )
      .background(.white)
      .accessibilityLabel(content.title)
    case .svg:
      SandboxedPage(html: DocumentText.drawingFrame(content.content, title: content.title))
        .background(.white)
        .accessibilityLabel(content.title)
    case .csv: DocumentTable(content: content.content)
    case .diagram:
      DiagramView(
        title: content.title, content: content.content,
        sources: chat.sources(of: document.id, version: shown)
      ) {
        ReadingText(content: .init(text: content.content, palette: palette))
      }
    case .text: ReadingText(content: .init(text: content.content, palette: palette))
    }
  }

  // MARK: Toolbar

  private func toolbar(_ page: DocumentContent?) -> some View {
    HStack(spacing: 4) {
      Text(document.ref.name)
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
        .lineLimit(1)
        .truncationMode(.tail)
        .help(document.ref.name)
      if latest > 1 {
        MenuButton(id: "document:version", entries: versions) { _ in
          HStack(spacing: 4) {
            Text("Version \(shown)")
            Image(systemName: "chevron.down").font(.system(size: 9, weight: .medium))
          }
        }
        .buttonStyle(.app(.ghost, height: 28, padding: 8, fontSize: 12))
        .fixedSize()
      }
      Spacer(minLength: 4)
      if kind != .text {
        tool(
          source ? "eye" : "chevron.left.forwardslash.chevron.right",
          source ? "Show preview" : "Show source"
        ) { source.toggle() }
      }
      tool("doc.on.doc", "Copy document") { if let page { copy(page) } }
        .disabled(page == nil)
      if kind == .markdown {
        MenuButton(
          id: "document:download", placement: .below(.trailing), entries: { exports(page) }
        ) {
          _ in
          Image(systemName: "square.and.arrow.down")
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(palette.mutedForeground.color)
        }
        .buttonStyle(.icon(size: 28))
        .disabled(page == nil)
        .help("Download document")
        .accessibilityLabel("Download document")
      } else {
        tool("square.and.arrow.down", "Download document") {
          if let page { save(document.ref.name, Data(page.content.utf8)) }
        }
        .disabled(page == nil)
      }
    }
    .padding(.leading, 12)
    .padding(.trailing, 8)
    .frame(height: 40)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }

  private func tool(_ icon: String, _ label: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(symbol: icon)
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(palette.mutedForeground.color)
    }
    .buttonStyle(.icon(size: 28))
    .help(label)
    .accessibilityLabel(label)
  }

  private func versions() -> [MenuEntry] {
    (1...latest).reversed().map { number in
      .item(
        "Version \(number)" + (number == latest ? " (latest)" : ""), checked: number == shown
      ) {
        // Following the latest shows it as it changes, too.
        chat.panel.versions[document.id] = number == latest ? nil : number
      }
    }
  }

  // MARK: Taking it elsewhere

  private func exports(_ page: DocumentContent?) -> [MenuEntry] {
    guard let page else { return [] }
    let name = document.ref.name
    let stem = name.lastIndex(of: ".").map { String(name[..<$0]) } ?? name
    return [
      .item("Word (.docx)") {
        save(stem + ".docx", WordFile.data(title: page.title, markdown: page.content))
      },
      .item("PDF") {
        save(stem + ".pdf", PrintedDocument.pdf(title: page.title, markdown: page.content))
      },
      .item("Markdown (.md)") { save(name, Data(page.content.utf8)) },
    ]
  }

  /// What is on screen: the text as it reads, or the Markdown itself in the source view.
  private func copy(_ page: DocumentContent) {
    guard kind == .markdown, !source else {
      return model.copy(page.content, message: "Document copied")
    }
    let tree = DocumentTree(page.content)
    let board = NSPasteboard.general
    board.clearContents()
    let copied =
      board.setString(tree.html, forType: .html)
      && board.setString(tree.plainText, forType: .string)
    model.toast(
      copied ? "Document copied" : "Could not copy document", isError: !copied)
  }

  /// Asks where to put a file. The app may only write where the person says.
  private func save(_ name: String, _ data: Data) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = name
    if let type = UTType(filenameExtension: (name as NSString).pathExtension) {
      panel.allowedContentTypes = [type]
    }
    panel.canCreateDirectories = true
    let done: (NSApplication.ModalResponse) -> Void = { answer in
      guard answer == .OK, let url = panel.url else { return }
      do {
        try data.write(to: url, options: .atomic)
      } catch {
        model.toast(errorMessage(error), isError: true)
      }
    }
    if let window = NSApp.keyWindow ?? NSApp.mainWindow {
      panel.beginSheetModal(for: window, completionHandler: done)
    } else {
      panel.begin(completionHandler: done)
    }
  }
}

// MARK: - Previews

/// Set as a page to read rather than as a message: headings stand out and text has room. It ends
/// in empty space, so its last lines can be scrolled up to read.
struct DocumentPage: View {
  let content: String
  /// The agent is at work, so what is still to be written may yet be.
  var writing = false
  @Environment(\.palette) private var palette

  var body: some View {
    let parts = DocumentText.parts(content)
    GeometryReader { geometry in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 12) {
          ForEach(parts.indices, id: \.self) { index in
            part(parts[index], first: index == 0)
              .transition(.opacity)
          }
        }
        .animation(writing ? .easeOut(duration: 0.3) : nil, value: parts.count)
        .frame(maxWidth: 672, alignment: .leading)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 24)
        .padding(.top, 24)
        .padding(.bottom, geometry.size.height * 0.3)
      }
    }
    // A document has no address of its own, so only links to other sites lead anywhere.
    .environment(
      \.openURL,
      OpenURLAction {
        ["http", "https", "mailto"].contains($0.scheme?.lowercased()) ? .systemAction : .discarded
      })
  }

  @ViewBuilder
  private func part(_ part: DocumentText.Part, first: Bool) -> some View {
    switch part {
    case .heading(let level, let text):
      let size: CGFloat = level == 1 ? 24 : level == 2 ? 18 : level == 3 ? 16 : 15
      Text(InlineMarkdown.render(text, size: size, palette: palette))
        .font(.app(size, .semibold))
        .tracking(level == 1 ? -0.4 : 0)
        .foregroundStyle(palette.foreground.color)
        .tint(palette.foreground.color)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, first ? 0 : level == 1 ? 12 : level == 2 ? 8 : 0)
        .accessibilityAddTraits(.isHeader)
    case .pending(let section):
      Text(writing ? section : "Not written: " + section)
        .font(writing ? .app(15) : .slanted(Typeface.sans(15)))
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
        .shimmer(writing)
    case .text(let text): MarkdownView(text: text, size: 15).equatable()
    }
  }
}

/// A comma-separated file as a table, whose first row stays in view.
private struct DocumentTable: View {
  let content: String
  @Environment(\.palette) private var palette
  @State private var table: Table?

  /// More rows than this are slow to lay out, and nobody reads them here.
  private static let most = 1000

  private struct Table: Equatable {
    var head: [String]
    var rows: [[String]]
    var total: Int
    var widths: [CGFloat]

    init(_ content: String) {
      let all = DocumentText.rows(csv: content)
      head = all.first ?? []
      total = max(0, all.count - 1)
      rows = Array(all.dropFirst().prefix(DocumentTable.most))
      let columns = max(head.count, rows.map(\.count).max() ?? 0)
      let regular = Typeface.sans(13)
      let bold = Typeface.sans(13, .medium)
      func measure(_ text: String, _ font: NSFont) -> CGFloat {
        text.split(separator: "\n").map {
          ceil(($0.prefix(200) as Substring as NSString).size(withAttributes: [.font: font]).width)
        }.max() ?? 0
      }
      let head = head
      let rows = rows
      widths = (0..<columns).map { column in
        var widest = head.indices.contains(column) ? measure(head[column], bold) : 0
        for row in rows where row.indices.contains(column) && widest < 360 {
          widest = max(widest, measure(row[column], regular))
        }
        // The heading stays on one line, and what is under it wraps.
        let least = head.indices.contains(column) ? measure(head[column], bold) : 0
        return max(least, min(360, widest)) + 24 + 2
      }
    }
  }

  var body: some View {
    GeometryReader { geometry in
      if let table {
        if table.head.isEmpty {
          Text("This table is empty.")
            .font(.app(14))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(16)
        } else {
          grid(table, in: geometry.size)
        }
      }
    }
    .onChange(of: content, initial: true) { table = Table(content) }
  }

  private func grid(_ table: Table, in size: CGSize) -> some View {
    let needed = table.widths.reduce(0, +)
    // Columns share what room is left over.
    let extra = max(0, size.width - needed) / CGFloat(max(1, table.widths.count))
    let widths = table.widths.map { $0 + extra }
    let width = max(size.width, needed)
    return ScrollView(.horizontal) {
      ScrollView(.vertical) {
        LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
          Section {
            ForEach(table.rows.indices, id: \.self) { index in
              row(table.rows[index], widths, head: false)
                .overlay(alignment: .bottom) { Hairline() }
            }
            if table.total > table.rows.count {
              Text(
                "Showing the first \(Self.most.formatted(Self.english)) of \(table.total.formatted(Self.english)) rows. Download the file to see them all."
              )
              .font(.app(14))
              .foregroundStyle(palette.mutedForeground.color)
              .padding(12)
            }
          } header: {
            row(table.head, widths, head: true)
              .background(palette.muted.color, ignoresSafeAreaEdges: [])
          }
        }
        .frame(width: width, alignment: .leading)
        .padding(.bottom, size.height * 0.3)
      }
      .scrollIndicators(.never)
      .frame(width: width)
    }
  }

  private static let english = IntegerFormatStyle<Int>(locale: Locale(identifier: "en_US"))

  private func row(_ cells: [String], _ widths: [CGFloat], head: Bool) -> some View {
    HStack(alignment: .top, spacing: 0) {
      ForEach(widths.indices, id: \.self) { column in
        Text(cells.indices.contains(column) ? cells[column] : "")
          .font(.app(13, head ? .medium : .regular))
          .foregroundStyle(palette.foreground.color)
          .lineLimit(head ? 1 : nil)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 12)
          .padding(.vertical, head ? 8 : 6)
          .frame(width: widths[column], alignment: .topLeading)
      }
    }
  }
}
