import Foundation

// The model control's rules, following the web app's `lib/models.ts`.

/// What the message box will send with. `pinned` means one specific model rather than the
/// recommended set.
struct ModelChoice: Equatable {
  var model: String
  var effort: String
  var pinned: Bool
}

/// One step of the slider: a model at a thinking level.
struct ModelStop: Equatable {
  var model: String
  var effort: String
}

enum ModelLadder {
  /// The most steps the recommended set offers.
  static let maxStops = 6

  /// Every model, lightest first, each from light to high thinking.
  static func allStops(_ models: TaskModels) -> [ModelStop] {
    models.available.flatMap { model in Effort.all.map { ModelStop(model: model, effort: $0) } }
  }

  static func defaultChoice(_ models: TaskModels) -> ModelChoice {
    ModelChoice(model: models.default, effort: models.effort ?? "medium", pinned: false)
  }

  /// The recommended set: at most `maxStops` of all model and thinking pairs, from the
  /// lightest to the strongest, evenly spaced and always including the deployment's default.
  static func ladder(_ models: TaskModels) -> [ModelStop] {
    let all = allStops(models)
    guard all.count > maxStops else { return all }
    let last = Double(all.count - 1)
    var picks = (0..<maxStops).map { Int((Double($0) * last / Double(maxStops - 1)).rounded()) }
    let start = defaultChoice(models)
    if let home = all.firstIndex(where: { $0.model == start.model && $0.effort == start.effort }),
      !picks.contains(home)
    {
      // Swap the default for the nearest inner pick, keeping both ends.
      var nearest = 1
      for index in 2..<(picks.count - 1)
      where abs(picks[index] - home) < abs(picks[nearest] - home) {
        nearest = index
      }
      picks[nearest] = home
      picks.sort()
    }
    return picks.map { all[$0] }
  }

  /// A saved choice that still fits the catalog, or the deployment's default. A
  /// recommended-set choice no longer on the slider moves to its nearest step.
  static func current(_ models: TaskModels, saved: ModelSelection) -> ModelChoice {
    let fallback = defaultChoice(models)
    guard let model = saved.model, models.available.contains(model) else { return fallback }
    let effort = saved.effort.flatMap { Effort.all.contains($0) ? $0 : nil } ?? fallback.effort
    let choice = ModelChoice(model: model, effort: effort, pinned: saved.pinned ?? false)
    if choice.pinned { return choice }
    let all = allStops(models)
    func rank(_ stop: ModelStop) -> Int {
      all.firstIndex(of: stop) ?? -1
    }
    let target = rank(ModelStop(model: choice.model, effort: choice.effort))
    let steps = ladder(models)
    guard var best = steps.first else { return fallback }
    for stop in steps.dropFirst() where abs(rank(stop) - target) < abs(rank(best) - target) {
      best = stop
    }
    return ModelChoice(model: best.model, effort: best.effort, pinned: false)
  }

  struct ChatChoice: Equatable {
    var choice: ModelChoice
    /// What to send with the next message. Nil when nothing differs from the chat.
    var model: String?
    var effort: String?
    /// The chosen model has left the catalog.
    var unavailable: Bool
  }

  /// The choice inside a chat. Queued messages share a turn, and a draft can still override
  /// the last explicit settings among them.
  static func chat(
    _ models: TaskModels, task: (model: String?, effort: String?), queued: [QueuedMessage],
    draft: ModelSelection
  ) -> ChatChoice {
    let model = task.model ?? models.default
    let effort = task.effort ?? models.effort ?? "medium"
    let queuedModel = queued.last { $0.model != nil }?.model ?? model
    let queuedEffort = queued.last { $0.effort != nil }?.effort ?? effort
    let selected = ModelStop(
      model: draft.model ?? queuedModel, effort: draft.effort ?? queuedEffort)
    // Keep exact saved settings when a pair falls between recommended stops.
    let choice = ModelChoice(
      model: selected.model, effort: selected.effort,
      pinned: draft.pinned == true || !ladder(models).contains(selected))
    let changeModel = choice.model != model || choice.model != queuedModel
    let changeEffort = choice.effort != effort || choice.effort != queuedEffort
    let changes = changeModel || changeEffort
    return ChatChoice(
      choice: choice,
      model: changeModel ? choice.model : nil,
      effort: changes ? choice.effort : nil,
      // An existing chat can keep a retired model, including when only effort changes.
      unavailable: changeModel && !models.available.contains(choice.model))
  }

  /// Display names for every model, with the provider added where two would read the same.
  static func names(_ ids: [String]) -> [String: String] {
    var counts: [String: Int] = [:]
    for id in ids { counts[modelName(id), default: 0] += 1 }
    var names: [String: String] = [:]
    for id in ids {
      let name = modelName(id)
      let provider = id.firstIndex(of: ":").map { String(id[..<$0]) } ?? ""
      names[id] = (counts[name] ?? 0) > 1 && !provider.isEmpty ? "\(name) (\(provider))" : name
    }
    return names
  }
}
