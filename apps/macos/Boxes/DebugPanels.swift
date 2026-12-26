#if DEBUG
  import SwiftUI

  /// Opens what a photograph cannot reach by itself: the publishing parts that other pages
  /// place, and one item of a tool. For `DebugSnapshot`.
  @MainActor
  enum DebugPanels {
    /// - "publish" and "publish-form" open the dialog, "publish-parts" shows its buttons and rows.
    /// - "agent:<id>", "request:<number>", "source:<n>" and "side:<id>" open one item, and
    ///   "documents:<id>:<version>" an older version of a document.
    static func show(_ name: String, _ model: AppModel) async {
      guard let chat = model.currentChat else { return }
      for _ in 0..<50 where !chat.loaded || (name.hasPrefix("publish") && chat.changes.draft == nil)
      {
        try? await Task.sleep(nanoseconds: 100_000_000)
      }
      let parts = name.split(separator: ":").map(String.init)
      switch parts[0] {
      case "publish", "publish-form":
        model.panelDialog = .publish(
          PublishDialog(
            chat: chat, repository: nil, app: model, form: parts[0] == "publish-form"))
      case "publish-parts":
        model.floating.show(
          Floating.Surface(
            id: "debug", anchor: CGRect(x: 300, y: 60, width: 1, height: 1),
            placement: .below(.leading),
            content: { AnyView(PublishingParts(chat: chat).floatingPanel()) }))
      case "agent" where parts.count == 2: model.openAgents(parts[1])
      case "side" where parts.count == 2: model.openPanel(.sideChat, parts[1])
      case "request" where parts.count == 2:
        let home = chat.task?.repoUrl ?? ""
        model.openRequest(
          RequestLink(number: Int(parts[1]) ?? 0, url: home + "/pull/" + parts[1]))
      case "documents" where parts.count == 3:
        model.openDocument(parts[1], version: Int(parts[2]))
      case "source" where parts.count == 2:
        let answers = chat.items.compactMap { item -> SaidMessage.Completion? in
          if case .message(let message) = item.kind { message.completion } else { nil }
        }
        if let answer = answers.last(where: { !$0.citations.isEmpty }),
          let index = Int(parts[1]), answer.citations.indices.contains(index)
        {
          model.openSource(
            SourcePlace(seq: answer.seq, index: index, citation: answer.citations[index]))
        }
      default: break
      }
    }
  }

  private struct PublishingParts: View {
    let chat: ChatModel
    @Environment(\.palette) private var palette

    var body: some View {
      VStack(alignment: .leading, spacing: 16) {
        HStack(spacing: 16) {
          PublishButton(chat: chat)
          PublishButton(chat: chat, kind: .outline)
        }
        PublishSuggestion(chat: chat)
        ForEach(["pushing", "blocked", "published"], id: \.self) { phase in
          PublicationStatus(receipt: receipt(phase, link: false))
        }
        PublicationStatus(receipt: receipt("published", link: true))
      }
      .padding(16)
      .frame(width: 520, alignment: .leading)
    }

    private func receipt(_ phase: String, link: Bool) -> Publication {
      Publication(
        id: "p", revision: "r", phase: phase, operation: link ? "pull-request" : "push",
        branch: "agent-factory/greeting", target: "main", repository: "acme/widgets", pushed: true,
        link: link
          ? RequestLink(number: 12, url: (chat.task?.repoUrl ?? "https://example.com") + "/pull/12")
          : nil)
    }
  }
#endif
