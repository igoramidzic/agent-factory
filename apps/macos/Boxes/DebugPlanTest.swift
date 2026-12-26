#if DEBUG
  import AppKit

  /// Plan mode's part of the self-test: the command in a new chat, and the card in a chat with a
  /// plan that waits, where the server has one. Like the message box's part, it only sends with
  /// `-selftestSend YES`, which is never for a real server.
  extension DebugSelfTest {
    static func plans(_ model: AppModel) async {
      await planCommand(model)
      guard let task = model.orderedChats.first(where: { $0.planReady == true }) else {
        return log("selftest: skipped deciding on a plan (needs a chat with one that waits)")
      }
      await deciding(model, task.id)
    }

    private static func planCommand(_ model: AppModel) async {
      let saved = model.draft
      defer { model.draft = saved }
      model.newChat()
      model.draft = NewChatDraft()
      await expect(
        "the new chat has the keyboard",
        box?.hints.placeholder == "Describe a task or ask a question")

      await enter("/pl")
      await press("\r")
      await expect("Return puts /plan in the message", model.draft.text == "/plan ")
      await expect("it is a mark", box?.marks == ["/plan"])
      await enter("the header")
      await expect(
        "the chat would start with a plan",
        model.draftPlanMode.planning && !model.draftPlanMode.on)
      await clear(model)
      await expect("without the command it would not", !model.draftPlanMode.planning)

      await enter("/plan")
      await press("\r")
      await press("\r")
      await expect(
        "/plan alone turns the mode on",
        model.draft.text.isEmpty && model.draftPlanMode.on && !model.creating)
      await expect("the box asks what to plan", box?.hints.placeholder == "Describe what to plan")
      await enter("/plan")
      await press("\r")
      await expect(
        "/plan again turns it off", model.draft.text.isEmpty && !model.draftPlanMode.planning)
    }

    private static func deciding(_ model: AppModel, _ id: String) async {
      model.open(id)
      let chat = model.chat(id)
      chat.draft = ""
      await expect("a waiting plan asks for a decision", chat.decision != nil)
      await expect(
        "it opens beside the chat", chat.panel.state == .open && chat.activeTab.tool == .plan)
      await expect("the card is in place of the box", box == nil)
      let first = chat.decision?.seq

      await press(DebugInput.escape)
      await expect("Esc asks what should change", box?.hints.placeholder == "What should change?")
      await enter("Keep the names")
      await press(DebugInput.escape)
      await expect("Esc again goes back", box == nil && chat.panel.state == .open)
      await press(DebugInput.escape)
      await expect("what was written is kept", box?.raw == "Keep the names")
      guard UserDefaults.standard.bool(forKey: "selftestSend") else {
        chat.draft = ""
        return
      }

      await press("\r")
      await expect("a change is a message", chat.isLive && chat.draft.isEmpty)
      await expect(
        "the plan comes back changed", chat.decision != nil && chat.decision?.seq != first)
      await expect("the card asks again", box == nil)
      model.openPlan(first)
      await expect("an earlier plan can be read", chat.panel.plan == first)
      chat.leavePlanning()
      await expect("turning the mode off brings the box back", chat.decision == nil && box != nil)
      chat.setPlanning(true)
      await expect("turning it on brings the card back", chat.decision != nil && box == nil)

      await press("\r", [.command])
      await expect("⌘↵ accepts the plan", chat.plans.last?.approved == true)
      await expect("the mode is off then", chat.planMode?.planning == false && !chat.isLive)
      await expect("and the box is back", box?.hints.placeholder == "Send a message…")
    }
  }
#endif
