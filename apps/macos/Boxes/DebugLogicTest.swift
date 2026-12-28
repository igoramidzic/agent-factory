#if DEBUG
  import Foundation

  /// The self-test's part for plain rules, where a wrong answer is hard to see on screen. It
  /// needs no server and touches nothing in the window.
  extension DebugSelfTest {
    static func logic() {
      diffs()
      markdown()
      copies()
      chatList()
      dragging()
      check(
        "a number too large for a whole one is left out",
        ["n": JSONValue.number(1e300)].int("n") == nil && ["n": JSONValue.number(7.9)].int("n") == 7)
      check(
        "a very long chat is drawn less often, and never stops",
        ChatModel.pause(after: 0.001) == 0.016 && ChatModel.pause(after: 0.07) > 0.2
          && ChatModel.pause(after: 60) == 0.5)
      let request = "Open a merge request."
      check(
        "a request goes on in its own words once GitLab is connected",
        Offers.resumption(request) == "GitLab is connected now.\n\n" + request
          && Offers.resumption("/release the app") == "/release the app"
          && Offers.resumption(nil).hasSuffix("Go ahead with my request."))
      check(
        "every changelog entry has a symbol for its icon",
        !ChangelogEntry.all.isEmpty && ChangelogEntry.all.allSatisfy { $0.icon != "sparkles" })
    }

    private static func diffs() {
      let lines = [
        "@@ -1,3 +1,4 @@ class Greeter", " using System;", "-old line;", "+new line;", "+another;",
        " }",
      ]
      let read = Diff.lines(lines.joined(separator: "\n"))
      check(
        "a diff is read line by line",
        read.map(\.kind) == [.hunk, .context, .removed, .added, .added, .context]
          && read.map(\.old) == [nil, 1, 2, nil, nil, 3] && read.map(\.new) == [nil, 1, nil, 2, 3, 4])
      check(
        "so is one of a file with Windows line endings",
        Diff.lines(lines.joined(separator: "\r\n")) == read)
    }

    private static func markdown() {
      let text = "Hi\n\n```ts\nconst a = 1\n\nrun()\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nBye"
      let read: [MarkdownBlock] = [
        .paragraph("Hi"), .code(language: "ts", text: "const a = 1\n\nrun()"),
        .table(header: ["a", "b"], rows: [["1", "2"]]), .paragraph("Bye"),
      ]
      check("Markdown is read block by block", MarkdownParser.blocks(text) == read)
      check(
        "so is text with Windows line endings",
        MarkdownParser.blocks(text.replacingOccurrences(of: "\n", with: "\r\n")) == read
          && DocumentTree(text.replacingOccurrences(of: "\n", with: "\r\n")).html
            == DocumentTree(text).html)

      func list(_ items: [MarkdownBlock]...) -> MarkdownBlock {
        .list(ordered: false, start: 1, items: items)
      }
      let nested = [list([.paragraph("a"), list([.paragraph("b")], [.paragraph("c")])], [.paragraph("d")])]
      check("a list nests by spaces", MarkdownParser.blocks("- a\n  - b\n  - c\n- d") == nested)
      check("a list nests by tabs", MarkdownParser.blocks("- a\n\t- b\n\t- c\n- d") == nested)
      check(
        "a list that starts with a tab keeps its text",
        MarkdownParser.blocks("\t- item one") == [list([.paragraph("item one")])])
    }

    private static func copies() {
      func text(_ markdown: String) -> String { DocumentTree(markdown).plainText }
      check(
        "a link whose text wraps keeps its words apart",
        text("See [this\n  long bug\n  report](https://example.com).") == "See this long bug report."
          && text("> Some [security\n> risks](https://example.com)") == "Some security risks")
      check(
        "code that looks like one stays as it is",
        text("```js\na[1,\n 2](x)\n```") == "a[1,\n 2](x)")
      check(
        "raw HTML behind a comment is kept",
        text("<!-- a -->\n<div>b</div>\n\n<!-- c\n\nd -->") == "<div>b</div>")
    }

    private static func chatList() {
      func chat(_ id: String, _ day: Int, _ status: String = "completed", updated: Int = 0) -> TaskDto {
        TaskDto(
          id: id, title: id, prompt: "", status: status, createdAt: "2026-01-0\(day)",
          updatedAt: "2026-02-0\(updated)")
      }
      let start = ChatList([
        chat("old", 1), chat("gone", 3), chat("left", 3), chat("busy", 4, "running"), chat("known", 5),
      ])
      // While the page is on its way, one ends, one starts and one is deleted.
      var now = start
      now.put(chat("busy", 4, updated: 2))
      now.put(chat("new", 6, "running", updated: 2))
      now.remove("gone")
      let page = [
        chat("known", 5, "failed", updated: 1), chat("busy", 4, "running"), chat("gone", 3),
      ]
      let next = now.refreshed(by: page, oldest: "2026-01-03", since: start)
      check("a fresh page brings what changed", next.list["known"]?.status == "failed")
      check("it does not undo what changed since", next.list["busy"]?.status == "completed")
      check("a chat that started since stays", next.list["new"] != nil)
      check("one that was deleted since stays away", next.list["gone"] == nil)
      check("one that the page no longer has goes", next.list["left"] == nil)
      check("older pages stay", next.hasOlder && next.list["old"] != nil)
    }

    private static func dragging() {
      func issue(_ id: Int, _ status: String) -> JiraIssue {
        JiraIssue(
          id: id, revision: 1, label: "", summary: "", description: "", status: status,
          kind: "Task", priority: "Low")
      }
      let drag = JiraDrag()
      drag.columns["Done"] = CGRect(x: 0, y: 0, width: 200, height: 400)
      let board = [issue(1, "Ready"), issue(2, "Ready")]
      let point = CGPoint(x: 50, y: 50)
      // The first card is taken off the board before the button comes up.
      drag.move(board[0], from: point, to: point, on: board)
      drag.move(board[1], from: point, to: point, on: board)
      check("a drag that never ended does not move its issue later", drag.drop()?.issue.id == 2)
      drag.move(board[0], from: point, to: point, on: board)
      drag.check(board)
      check("a card stays in the hand while the board is as it was", drag.issue?.id == 1)
      drag.check([issue(1, "In review"), board[1]])
      check("a card that someone else moved is let go", drag.issue == nil)
    }
  }
#endif
