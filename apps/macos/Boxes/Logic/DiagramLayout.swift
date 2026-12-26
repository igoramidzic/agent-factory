import Foundation

/// Where the parts of a diagram stand and how the lines between them run.
///
/// The web app leaves this to dagre (`lib/diagram-layout.ts`). This lays parts out in rows the
/// same way: each row holds what the one before it calls, the order within a row keeps lines
/// from crossing, and a line that passes a row takes up room in it. A group is laid out as a
/// whole, so nothing else ends up inside its frame.
struct DiagramLayout: Sendable {
  enum Direction: Sendable {
    case down, right
  }

  struct Line: Sendable {
    /// From the edge of one part to the edge of the other.
    var points: [CGPoint]
    /// Where the arrow points, in degrees clockwise from the right.
    var angle: Double
    var label: CGPoint?
  }

  var direction: Direction
  var size: CGSize
  var parts: [String: CGRect]
  var groups: [String: CGRect]
  /// In the order of the diagram's links.
  var lines: [Line]

  init(_ diagram: Diagram, _ direction: Direction) {
    self = Rows(diagram).placed(direction)
  }

  fileprivate init(
    direction: Direction, size: CGSize, parts: [String: CGRect], groups: [String: CGRect],
    lines: [Line]
  ) {
    self.direction = direction
    self.size = size
    self.parts = parts
    self.groups = groups
    self.lines = lines
  }

  /// The layout that a space shows larger, whichever way it runs.
  static func best(for diagram: Diagram, in space: CGSize) -> DiagramLayout {
    let rows = Rows(diagram)
    let down = rows.placed(.down)
    let right = rows.placed(.right)
    return fitting(down.size, in: space) >= fitting(right.size, in: space) ? down : right
  }

  /// How large a box can be shown in a space, without growing past its own size.
  static func fitting(_ box: CGSize, in space: CGSize) -> CGFloat {
    min(1, space.width / box.width, space.height / box.height)
  }

  /// A curve leaves and meets every point straight on. Gives the two points it bends by.
  func bends(from: CGPoint, to: CGPoint) -> (CGPoint, CGPoint)? {
    switch direction {
    case .down:
      if from.x == to.x { return nil }
      let half = (from.y + to.y) / 2
      return (CGPoint(x: from.x, y: half), CGPoint(x: to.x, y: half))
    case .right:
      if from.y == to.y { return nil }
      let half = (from.x + to.x) / 2
      return (CGPoint(x: half, y: from.y), CGPoint(x: half, y: to.y))
    }
  }
}

// MARK: - Sizes

private enum Measure {
  /// The part's box leaves this much beside its label: padding, picture and borders.
  static let beside: CGFloat = 46
  static let letter: CGFloat = 8.3
  static let width: ClosedRange<CGFloat> = 100...212
  /// Room around the parts of a group. Its label stands above them.
  static let padding: CGFloat = 14
  static let heading: CGFloat = 28
  static let margin: CGFloat = 16
  /// How far apart lines leave the same side of a part.
  static let spread: CGFloat = 22
  /// Between two parts beside each other, and between two lines.
  static let apart: CGFloat = 32
  static let linesApart: CGFloat = 20

  /// A part's box fits its label, estimated so that nothing has to be drawn first.
  static func part(_ part: Diagram.Part) -> CGSize {
    let width = CGFloat(part.label.utf16.count) * letter + beside
    // The box shows two lines at most. A folded group says below them how many parts it has.
    return CGSize(
      width: min(self.width.upperBound, max(self.width.lowerBound, width)).rounded(),
      height: (width > self.width.upperBound ? 60 : 42) + (part.folded == nil ? 0 : 14))
  }

  static func label(_ text: String) -> CGSize {
    CGSize(width: CGFloat(text.utf16.count) * 6 + 12, height: 18)
  }
}

// MARK: - Which way links run

private enum Order {
  /// The links that go back to where a call came from. Turning them around leaves no cycle, so
  /// the layout can run one way. It starts from people and clients, since a request does, and
  /// then from parts that nothing calls.
  ///
  /// Groups come first, each as a whole. A part that answers the group above it then stands in
  /// that group's place, and no group is stretched around what it calls.
  static func back(in diagram: Diagram, unit: [String: Int]) -> Set<Int> {
    let called = Set(diagram.links.map(\.to))
    func first(_ part: Diagram.Part) -> Int {
      switch part.kind {
      case .person: 0
      case .client: 1
      default: called.contains(part.id) ? 3 : 2
      }
    }
    let ordered = diagram.parts.enumerated()
      .sorted { (first($0.element), $0.offset) < (first($1.element), $1.offset) }
      .map(\.element.id)
    var back: Set<Int> = []

    func turnAround<Name: Hashable>(
      _ name: (String) -> Name, among: (Diagram.Link) -> Bool
    ) {
      var next: [Name: [(to: Name, link: Int)]] = [:]
      for (index, link) in diagram.links.enumerated() where among(link) {
        next[name(link.from), default: []].append((name(link.to), index))
      }
      var seen: Set<Name> = []
      var above: Set<Name> = []
      func visit(_ at: Name) {
        guard seen.insert(at).inserted else { return }
        above.insert(at)
        for (to, link) in next[at] ?? [] {
          if above.contains(to) { back.insert(link) } else { visit(to) }
        }
        above.remove(at)
      }
      for id in ordered { visit(name(id)) }
    }
    turnAround({ unit[$0] ?? 0 }) { unit[$0.from] != unit[$0.to] }
    turnAround({ $0 }) { unit[$0.from] == unit[$0.to] }
    return back
  }

  /// Each one's row: below everything that leads to it, and no further from what it leads to
  /// than it has to be.
  static func ranks(count: Int, _ edges: [(from: Int, to: Int)]) -> [Int] {
    var rank = [Int](repeating: 0, count: count)
    var changed = true
    while changed {
      changed = false
      for edge in edges where rank[edge.to] <= rank[edge.from] {
        rank[edge.to] = rank[edge.from] + 1
        changed = true
      }
    }
    // What leads to more than leads to it moves down to what it leads to.
    for _ in 0..<count {
      var moved = false
      for one in 0..<count {
        let out = edges.filter { $0.from == one }
        let into = edges.count { $0.to == one }
        guard out.count > into, let low = out.map({ rank[$0.to] }).min(), rank[one] < low - 1
        else { continue }
        rank[one] = low - 1
        moved = true
      }
      if !moved { break }
    }
    return rank
  }
}

// MARK: - Rows

/// The parts in rows, with the lines between them. Every other row is for labels.
private struct Rows {
  /// Something that takes up room in a row: a part, or a line on its way past.
  struct Cell {
    var part: Int?
    /// The link whose label stands here.
    var label: Int?
    var block: Int
    var row: Int
  }

  /// What is laid out as a whole: a group, a part on its own, or a line that passes by.
  struct Block {
    var framed = false
    var isLine = false
    var rows: [[Int]]
  }

  /// A row of blocks. All of its blocks have the same number of rows of cells.
  struct Band {
    var blocks: [Int] = []
    var firstRow = 0
    var rows = 1
  }

  /// Two cells in rows next to each other that a line runs through.
  struct Joint {
    let upper: Int
    let lower: Int
    /// How much it matters that the line is straight here.
    let weight: Double
  }

  let diagram: Diagram
  private var back: Set<Int> = []
  private var cells: [Cell] = []
  private var blocks: [Block] = []
  private var bands: [Band] = []
  private var cellOf: [String: Int] = [:]
  /// The cells that each link passes, from the upper end to the lower one.
  private var chains: [[Int]] = []
  private var above: [[(cell: Int, weight: Double)]] = []
  private var below: [[(cell: Int, weight: Double)]] = []

  init(_ diagram: Diagram) {
    self.diagram = diagram
    build()
    order()
  }

  private mutating func add(part: Int? = nil, block: Int, row: Int) -> Int {
    cells.append(Cell(part: part, block: block, row: row))
    return cells.count - 1
  }

  private mutating func build() {
    let parts = diagram.parts
    // Units: each group with its parts, and each part on its own.
    var unit: [String: Int] = [:]
    var members: [[Int]] = []
    var groupUnit: [String: Int] = [:]
    for (index, part) in parts.enumerated() {
      if let group = part.group {
        if groupUnit[group] == nil {
          groupUnit[group] = members.count
          members.append([])
        }
        unit[part.id] = groupUnit[group]
        members[groupUnit[group]!].append(index)
      } else {
        unit[part.id] = members.count
        members.append([index])
      }
    }
    back = Order.back(in: diagram, unit: unit)
    let indexOf = Dictionary(uniqueKeysWithValues: parts.enumerated().map { ($1.id, $0) })
    let links = diagram.links.enumerated().map { index, link in
      back.contains(index)
        ? (from: indexOf[link.to]!, to: indexOf[link.from]!)
        : (from: indexOf[link.from]!, to: indexOf[link.to]!)
    }
    let unitOf = parts.map { unit[$0.id]! }
    let within = links.filter { unitOf[$0.from] == unitOf[$0.to] }
    let between = links.filter { unitOf[$0.from] != unitOf[$0.to] }
      .map { (from: unitOf[$0.from], to: unitOf[$0.to]) }
    let inner = Order.ranks(count: parts.count, within)
    let outer = Order.ranks(count: members.count, between)
    let lowest = members.map { all in all.map { inner[$0] }.min() ?? 0 }
    let depth = members.indices.map { unit in
      (members[unit].map { inner[$0] }.max() ?? 0) - lowest[unit] + 1
    }

    // Bands: one for each row of units, with a row between them for the lines and labels.
    let last = outer.max() ?? 0
    var row = 0
    for rank in 0...last {
      if rank > 0 {
        bands.append(Band(firstRow: row, rows: 1))
        row += 1
      }
      let tallest = members.indices.filter { outer[$0] == rank }.map { depth[$0] }.max() ?? 1
      bands.append(Band(firstRow: row, rows: tallest * 2 - 1))
      row += tallest * 2 - 1
    }

    // What only leads on stands at the bottom of its band, beside what it leads to.
    let reached = Set(between.map(\.to))
    var cell = [Int](repeating: 0, count: parts.count)
    var blockOf = [Int](repeating: 0, count: members.count)
    for unit in members.indices {
      let band = outer[unit] * 2
      let rows = bands[band].rows
      let drop = reached.contains(unit) ? 0 : rows - (depth[unit] * 2 - 1)
      blockOf[unit] = blocks.count
      var block = Block(
        framed: parts[members[unit][0]].group != nil, rows: Array(repeating: [], count: rows))
      for index in members[unit] {
        let at = drop + (inner[index] - lowest[unit]) * 2
        cell[index] = add(part: index, block: blocks.count, row: at)
        cellOf[parts[index].id] = cell[index]
        block.rows[at].append(cell[index])
      }
      bands[band].blocks.append(blocks.count)
      blocks.append(block)
    }

    for (index, link) in links.enumerated() {
      let start = cells[cell[link.from]]
      let end = cells[cell[link.to]]
      var chain = [cell[link.from]]
      /// Where its label can stand.
      var places: [Int] = []
      func pass(_ rows: Range<Int>, in block: Int, _ self: inout Rows) {
        for row in rows {
          let passing = self.add(block: block, row: row)
          self.blocks[block].rows[row].append(passing)
          chain.append(passing)
        }
      }
      if start.block == end.block {
        pass(start.row + 1..<end.row, in: start.block, &self)
        places = chain.dropFirst().filter { cells[$0].row % 2 != start.row % 2 }
      } else {
        let from = outer[unitOf[link.from]] * 2
        let to = outer[unitOf[link.to]] * 2
        pass(start.row + 1..<bands[from].rows, in: start.block, &self)
        for band in from + 1..<to {
          bands[band].blocks.append(blocks.count)
          blocks.append(Block(isLine: true, rows: Array(repeating: [], count: bands[band].rows)))
          pass(0..<bands[band].rows, in: blocks.count - 1, &self)
          if band % 2 == 1, let here = chain.last { places.append(here) }
        }
        pass(0..<end.row, in: end.block, &self)
      }
      if diagram.links[index].label != nil, !places.isEmpty {
        cells[places[(places.count - 1) / 2]].label = index
      }
      chain.append(cell[link.to])
      chains.append(chain)
    }

    above = Array(repeating: [], count: cells.count)
    below = above
    for chain in chains {
      for (upper, lower) in zip(chain, chain.dropFirst()) {
        let ends = [upper, lower].count { cells[$0].part != nil }
        let weight = ends == 2 ? 1.0 : ends == 1 ? 2 : 8
        below[upper].append((lower, weight))
        above[lower].append((upper, weight))
      }
    }
  }

  // MARK: Order within the rows

  /// Each cell's place in its row, counted over the whole band.
  private func positions() -> [Double] {
    var position = [Double](repeating: 0, count: cells.count)
    for band in bands {
      for row in 0..<band.rows {
        var next = 0.0
        for block in band.blocks {
          for cell in blocks[block].rows[row] {
            position[cell] = next
            next += 1
          }
        }
      }
    }
    return position
  }

  private func crossings(_ position: [Double]) -> Int {
    var byRow: [Int: [(Double, Double)]] = [:]
    for band in bands {
      for block in band.blocks {
        for (row, inRow) in blocks[block].rows.enumerated() {
          for cell in inRow {
            for lower in below[cell] {
              byRow[band.firstRow + row, default: []].append((position[cell], position[lower.cell]))
            }
          }
        }
      }
    }
    var count = 0
    for lines in byRow.values {
      for (index, one) in lines.enumerated() {
        for other in lines[(index + 1)...]
        where (one.0 - other.0) * (one.1 - other.1) < 0 { count += 1 }
      }
    }
    return count
  }

  /// Sorts by where each one's neighbours are. One without any keeps its place.
  private static func sorted(_ all: [Int], by wish: (Int) -> Double?) -> [Int] {
    let wishes = all.map(wish)
    let moving = all.indices.filter { wishes[$0] != nil }
    let order = moving.sorted { (wishes[$0]!, $0) < (wishes[$1]!, $1) }
    var result = all
    for (slot, from) in zip(moving, order) { result[slot] = all[from] }
    return result
  }

  private mutating func sweep(down: Bool) {
    let beside = down ? above : below
    func mean(_ cells: [Int], _ position: [Double]) -> Double? {
      let near = cells.flatMap { beside[$0] }.map { position[$0.cell] }
      return near.isEmpty ? nil : near.reduce(0, +) / Double(near.count)
    }
    for band in down ? Array(bands.indices) : bands.indices.reversed() {
      let rows = bands[band].rows
      let first = down ? 0 : rows - 1
      var position = positions()
      bands[band].blocks = Self.sorted(bands[band].blocks) { block in
        mean(blocks[block].rows[first], position)
      }
      for step in 0..<rows {
        let row = down ? step : rows - 1 - step
        for block in bands[band].blocks where blocks[block].rows[row].count > 1 {
          blocks[block].rows[row] = Self.sorted(blocks[block].rows[row]) { mean([$0], position) }
        }
        position = positions()
      }
    }
  }

  private mutating func order() {
    var best = (count: crossings(positions()), bands: bands, blocks: blocks)
    for round in 0..<16 where best.count > 0 {
      sweep(down: round % 2 == 0)
      let count = crossings(positions())
      if count < best.count { best = (count, bands, blocks) }
    }
    bands = best.bands
    blocks = best.blocks
  }

  // MARK: Places

  /// Puts everything on the page. Along is the way the diagram runs, across is the other axis.
  func placed(_ direction: DiagramLayout.Direction) -> DiagramLayout {
    var across = Across(rows: self, direction: direction)
    across.settle()
    return drawing(across, direction)
  }

  /// Where each cell stands across the diagram.
  private struct Across {
    let rows: Rows
    /// How much room a cell takes across.
    let width: [CGFloat]
    /// The room of a group's frame before and after its parts.
    let before: CGFloat
    let after: CGFloat
    var at: [CGFloat]

    init(rows: Rows, direction: DiagramLayout.Direction) {
      self.rows = rows
      let down = direction == .down
      before = down ? Measure.padding : Measure.heading
      after = Measure.padding
      width = rows.cells.map { cell in
        let size =
          if let part = cell.part {
            Measure.part(rows.diagram.parts[part])
          } else if let label = cell.label {
            Measure.label(rows.diagram.links[label].label ?? "")
          } else {
            CGSize.zero
          }
        return down ? size.width : size.height
      }
      at = Array(repeating: 0, count: rows.cells.count)
    }

    private func gap(_ left: Int, _ right: Int) -> CGFloat {
      let parts = [left, right].count { rows.cells[$0].part != nil }
      let between = CGFloat(parts) * Measure.apart + CGFloat(2 - parts) * Measure.linesApart
      return width[left] / 2 + between / 2 + width[right] / 2
    }

    private func gapOfBlocks(_ left: Int, _ right: Int) -> CGFloat {
      let lines = [left, right].count { rows.blocks[$0].isLine }
      return
        (CGFloat(lines) * Measure.linesApart + CGFloat(2 - lines) * Measure.apart) / 2
    }

    /// From where to where a block reaches, with its frame.
    private func reach(_ block: Int) -> ClosedRange<CGFloat> {
      let framed = rows.blocks[block].framed
      var low = CGFloat.infinity
      var high = -CGFloat.infinity
      for cell in rows.blocks[block].rows.joined() {
        let inFrame = framed && rows.cells[cell].part != nil
        low = min(low, at[cell] - width[cell] / 2 - (inFrame ? before : 0))
        high = max(high, at[cell] + width[cell] / 2 + (inFrame ? after : 0))
      }
      return low...max(low, high)
    }

    /// The places nearest to those wished for that keep everything `gaps` apart, in order.
    private static func spread(
      _ wishes: [(at: CGFloat, weight: Double)], gaps: [CGFloat]
    ) -> [CGFloat] {
      // Without the gaps, places only have to rise. Neighbours that would not share one.
      var offsets: [CGFloat] = [0]
      for gap in gaps { offsets.append(offsets[offsets.count - 1] + gap) }
      var pools: [(sum: Double, weight: Double, count: Int)] = []
      for (index, wish) in wishes.enumerated() {
        let weight = max(wish.weight, 0.001)
        pools.append((Double(wish.at - offsets[index]) * weight, weight, 1))
        while pools.count > 1 {
          let last = pools[pools.count - 1]
          let prior = pools[pools.count - 2]
          guard prior.sum / prior.weight > last.sum / last.weight else { break }
          pools.removeLast()
          pools[pools.count - 1] = (
            prior.sum + last.sum, prior.weight + last.weight, prior.count + last.count
          )
        }
      }
      var places: [CGFloat] = []
      for pool in pools {
        for _ in 0..<pool.count {
          places.append(CGFloat(pool.sum / pool.weight) + offsets[places.count])
        }
      }
      return places
    }

    private enum Side {
      case above, below, both
    }

    private func near(_ cell: Int, _ side: Side) -> [(cell: Int, weight: Double)] {
      switch side {
      case .above: rows.above[cell]
      case .below: rows.below[cell]
      case .both: rows.above[cell] + rows.below[cell]
      }
    }

    private mutating func sweep(_ side: Side, down: Bool) {
      for index in down ? Array(rows.bands.indices) : rows.bands.indices.reversed() {
        let band = rows.bands[index]
        for block in band.blocks where rows.blocks[block].rows.contains(where: { $0.count > 1 })
          || rows.blocks[block].rows.count > 1
        {
          let all = rows.blocks[block].rows
          for row in down ? Array(all.indices) : all.indices.reversed() where !all[row].isEmpty {
            let wishes = all[row].map { cell in
              let near = near(cell, side)
              let weight = near.reduce(0) { $0 + $1.weight }
              let sum = near.reduce(0) { $0 + Double(at[$1.cell]) * $1.weight }
              return weight > 0 ? (at: CGFloat(sum / weight), weight: weight) : (at[cell], 0)
            }
            let gaps = zip(all[row], all[row].dropFirst()).map { gap($0, $1) }
            for (cell, place) in zip(all[row], Self.spread(wishes, gaps: gaps)) { at[cell] = place }
          }
        }
        // Then each block as a whole, so that they stay clear of each other.
        let reaches = band.blocks.map(reach)
        let wishes = band.blocks.enumerated().map { place, block in
          var sum = 0.0
          var weight = 0.0
          for cell in rows.blocks[block].rows.joined() {
            for other in near(cell, side) where rows.cells[other.cell].block != block {
              sum += Double(at[other.cell] - at[cell]) * other.weight
              weight += other.weight
            }
          }
          let shift = weight > 0 ? CGFloat(sum / weight) : 0
          return (at: reaches[place].lowerBound + shift, weight: weight)
        }
        let gaps = zip(band.blocks.indices, band.blocks.indices.dropFirst()).map { left, right in
          reaches[left].upperBound - reaches[left].lowerBound
            + gapOfBlocks(band.blocks[left], band.blocks[right])
        }
        for (place, start) in Self.spread(wishes, gaps: gaps).enumerated() {
          let shift = start - reaches[place].lowerBound
          for cell in rows.blocks[band.blocks[place]].rows.joined() { at[cell] += shift }
        }
      }
    }

    mutating func settle() {
      for round in 0..<16 {
        sweep(round % 2 == 0 ? .above : .below, down: round % 2 == 0)
        closeStrips()
      }
      for round in 0..<8 { sweep(.both, down: round % 2 == 0) }
      closeStrips()
      for _ in 0..<2 {
        for chain in rows.chains where chain.count > 2 { straighten(chain) }
      }
      closeStrips()
      for cell in at.indices { at[cell] = at[cell].rounded() }
    }

    /// Parts that pull at each other from afar drift apart. A strip from end to end of the diagram
    /// that nothing stands in is closed to the room that two parts need, frames included.
    private mutating func closeStrips() {
      let most = Measure.apart + before + after
      let order = at.indices.sorted { at[$0] - width[$0] / 2 < at[$1] - width[$1] / 2 }
      var reached = -CGFloat.infinity
      var closed: CGFloat = 0
      for cell in order {
        let start = at[cell] - width[cell] / 2
        if reached > -.infinity, start - reached > most { closed += start - reached - most }
        reached = max(reached, at[cell] + width[cell] / 2)
        at[cell] -= closed
      }
    }

    /// How far a line can move in its row without touching what stands beside it.
    private func room(_ cell: Int) -> (low: CGFloat, high: CGFloat) {
      let block = rows.cells[cell].block
      let row = rows.blocks[block].rows[rows.cells[cell].row]
      let place = row.firstIndex(of: cell) ?? 0
      let band = rows.bands.first { $0.blocks.contains(block) }
      let blocks = band?.blocks ?? []
      let beside = blocks.firstIndex(of: block) ?? 0
      var low = -CGFloat.infinity
      var high = CGFloat.infinity
      if place > 0 {
        low = at[row[place - 1]] + gap(row[place - 1], cell)
      } else if beside > 0 {
        low =
          reach(blocks[beside - 1]).upperBound + gapOfBlocks(blocks[beside - 1], block)
          + width[cell] / 2
      }
      if place < row.count - 1 {
        high = at[row[place + 1]] - gap(cell, row[place + 1])
      } else if beside < blocks.count - 1 {
        high =
          reach(blocks[beside + 1]).lowerBound - gapOfBlocks(block, blocks[beside + 1])
          - width[cell] / 2
      }
      // Rounding can leave it a hair less than none.
      return low <= high ? (low, high) : (at[cell], at[cell])
    }

    /// A line on its way past other rows bends as seldom as it can.
    private mutating func straighten(_ chain: [Int]) {
      let passing = chain.dropFirst().dropLast()
      let rooms = passing.map(room)
      var runs: [(low: CGFloat, high: CGFloat, cells: [Int])] = []
      for (cell, room) in zip(passing, rooms) {
        if let run = runs.last, max(run.low, room.low) <= min(run.high, room.high) {
          runs[runs.count - 1] = (
            max(run.low, room.low), min(run.high, room.high), run.cells + [cell]
          )
        } else {
          runs.append((room.low, room.high, [cell]))
        }
      }
      var prior = at[chain[0]]
      for (index, run) in runs.enumerated() {
        let end = at[chain[chain.count - 1]]
        // The last stretch runs straight into its end where there is room for that.
        let wish = index == runs.count - 1 && run.low <= end && end <= run.high ? end : prior
        let place = min(run.high, max(run.low, wish))
        for cell in run.cells { at[cell] = place }
        prior = place
      }
    }
  }

  // MARK: The drawing

  private func drawing(_ across: Across, _ direction: DiagramLayout.Direction) -> DiagramLayout {
    let down = direction == .down
    func size(_ cell: Cell) -> CGSize {
      if let part = cell.part { return Measure.part(diagram.parts[part]) }
      if let label = cell.label { return Measure.label(diagram.links[label].label ?? "") }
      return .zero
    }
    /// A point, or a size, from how far it is across and along.
    func point(_ across: CGFloat, _ along: CGFloat) -> CGPoint {
      down ? CGPoint(x: across, y: along) : CGPoint(x: along, y: across)
    }

    // Where each row begins and ends along the way.
    let hasFrames = blocks.contains(where: \.framed)
    let between: CGFloat = hasFrames ? 28 : 22
    var rowSpan: [ClosedRange<CGFloat>] = []
    var next: CGFloat = 0
    var rowOf = [Int](repeating: 0, count: cells.count)
    for band in bands {
      let framed = band.blocks.contains { blocks[$0].framed }
      if framed { next += down ? Measure.heading : Measure.padding }
      for row in 0..<band.rows {
        let inRow = band.blocks.flatMap { blocks[$0].rows[row] }
        let tall = inRow.map { down ? size(cells[$0]).height : size(cells[$0]).width }.max() ?? 0
        for cell in inRow { rowOf[cell] = band.firstRow + row }
        rowSpan.append(next...(next + tall))
        next += tall + between
      }
      if framed { next += Measure.padding }
    }
    func middle(_ cell: Int) -> CGFloat {
      let span = rowSpan[rowOf[cell]]
      return (span.lowerBound + span.upperBound) / 2
    }

    var placed: [String: CGRect] = [:]
    for part in diagram.parts {
      guard let cell = cellOf[part.id] else { continue }
      let size = Measure.part(part)
      let center = point(across.at[cell], middle(cell))
      placed[part.id] = CGRect(
        x: center.x - size.width / 2, y: center.y - size.height / 2, width: size.width,
        height: size.height)
    }
    var around: [String: CGRect] = [:]
    for group in diagram.groups {
      let inside = diagram.parts.filter { $0.group == group.id }.compactMap { placed[$0.id] }
      guard let first = inside.first else { continue }
      let box = inside.dropFirst().reduce(first) { $0.union($1) }
      around[group.id] = CGRect(
        x: box.minX - Measure.padding, y: box.minY - Measure.heading,
        width: box.width + Measure.padding * 2,
        height: box.height + Measure.heading + Measure.padding)
    }

    var lines = chains.indices.map { index in
      var via: [CGPoint] = []
      for cell in chains[index].dropFirst().dropLast() {
        let span = rowSpan[rowOf[cell]]
        // Straight past what stands beside it. It bends between the rows.
        via.append(point(across.at[cell], span.lowerBound))
        if span.upperBound > span.lowerBound {
          via.append(point(across.at[cell], span.upperBound))
        }
      }
      return back.contains(index) ? via.reversed() : via
    }
    joinToSides(&lines, placed, down: down)

    let labels = chains.indices.map { index in
      chains[index].first { cells[$0].label == index }
        .map { point(across.at[$0], middle($0)) }
    }
    var whole = placed.values.reduce(CGRect.null) { $0.union($1) }
    for box in around.values { whole = whole.union(box) }
    for corner in lines.joined() { whole = whole.union(CGRect(origin: corner, size: .zero)) }
    for (index, center) in labels.enumerated() {
      guard let center, let text = diagram.links[index].label else { continue }
      let size = Measure.label(text)
      whole = whole.union(
        CGRect(
          x: center.x - size.width / 2, y: center.y - size.height / 2, width: size.width,
          height: size.height))
    }

    // Everything moves so that it starts at the margin.
    let shift = CGSize(width: Measure.margin - whole.minX, height: Measure.margin - whole.minY)
    func moved(_ point: CGPoint) -> CGPoint {
      CGPoint(x: point.x + shift.width, y: point.y + shift.height)
    }
    return DiagramLayout(
      direction: direction,
      size: CGSize(
        width: whole.width + Measure.margin * 2, height: whole.height + Measure.margin * 2),
      parts: placed.mapValues { $0.offsetBy(dx: shift.width, dy: shift.height) },
      groups: around.mapValues { $0.offsetBy(dx: shift.width, dy: shift.height) },
      lines: lines.indices.map { index in
        DiagramLayout.Line(
          points: lines[index].map(moved),
          angle: (down ? 90 : 0) + (back.contains(index) ? 180 : 0),
          label: labels[index].map(moved))
      })
  }

  /// Gives each line its ends, spread over the side of the part that it leaves or meets.
  private func joinToSides(
    _ lines: inout [[CGPoint]], _ placed: [String: CGRect], down: Bool
  ) {
    struct Side: Hashable {
      let part: String
      let after: Bool
    }
    struct Port {
      let line: Int
      let first: Bool
      let toward: CGFloat
    }
    func across(_ point: CGPoint) -> CGFloat { down ? point.x : point.y }
    func middle(_ id: String) -> CGPoint {
      placed[id].map { CGPoint(x: $0.midX, y: $0.midY) } ?? .zero
    }
    var sides: [Side: [Port]] = [:]
    for (index, link) in diagram.links.enumerated() {
      let forward = !back.contains(index)
      sides[Side(part: link.from, after: forward), default: []].append(
        Port(line: index, first: true, toward: across(lines[index].first ?? middle(link.to))))
      sides[Side(part: link.to, after: !forward), default: []].append(
        Port(line: index, first: false, toward: across(lines[index].last ?? middle(link.from))))
    }
    for (side, ports) in sides {
      guard let box = placed[side.part] else { continue }
      let length = down ? box.width : box.height
      let gap = min(Measure.spread, length * 0.75 / CGFloat(ports.count))
      let ordered = ports.sorted { ($0.toward, $0.line) < ($1.toward, $1.line) }
      for (place, port) in ordered.enumerated() {
        let offset = length / 2 + (CGFloat(place) - CGFloat(ordered.count - 1) / 2) * gap
        let end =
          down
          ? CGPoint(x: box.minX + offset, y: side.after ? box.maxY : box.minY)
          : CGPoint(x: side.after ? box.maxX : box.minX, y: box.minY + offset)
        lines[port.line].insert(end, at: port.first ? 0 : lines[port.line].count)
      }
    }
  }
}
