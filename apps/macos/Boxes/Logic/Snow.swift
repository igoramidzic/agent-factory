import CoreGraphics

/// Snow for the new chat page. It falls, leaning a little with the breeze, until the pointer
/// stirs up the air and blows it about. It piles up on top of the message box, where it lands,
/// and the pointer scrapes it off. Follows the web app's `lib/snow.ts`. Plain numbers here; the
/// drawing is `Views/SnowView.swift`.
struct Snow {
  struct Flake {
    var at: CGPoint
    var radius: Double
    /// Points a second.
    var fall: Double
    /// Where it is in its sway from side to side.
    var sway: Double
    /// Sideways speed from stirred air, or left over from bouncing off the side of the box.
    var push = 0.0
    /// Downward speed from stirred air, on top of its fall. Below 0 it is lifted.
    var drop = 0.0
  }

  /// Air the pointer has set moving. It goes along with the pointer and curls back on both sides.
  private struct Puff {
    var at: CGPoint
    /// Points a second, in its middle.
    var across: Double
    var down: Double
    /// How far it reaches. It widens as it dies down.
    var size = Snow.puffSize
  }

  /// A bit of snow knocked off the pile. It flies off, falls and is gone.
  struct Grain {
    var at: CGPoint
    var radius: Double
    /// Points a second.
    var across: Double
    var down: Double
  }

  struct Wind {
    /// Sideways, in points a second. Below 0 it blows left.
    var speed = 0.0
    /// The speed it is building or dying down to.
    var toward = 0.0
    /// Seconds until it changes.
    var left = 0.0
    /// Seconds it has blown for, which moves the eddies on.
    var time = Double.random(in: 0...60)
    /// How far it has blown, which carries stronger and weaker patches across with it.
    var blown = 0.0

    init() {
      turn()
      speed = toward
    }

    /// The next turn of the breeze. It mostly turns round, and sometimes all but stops.
    private mutating func turn() {
      let round = Double.random(in: 0..<1) < 0.7
      let way = (speed < 0) == round ? 1.0 : -1.0
      let lull = Double.random(in: 0..<1) < 0.25
      toward = way * Double.random(in: lull ? 0...3 : 5...14)
      left = Double.random(in: 2.5...6.5)
    }

    mutating func step(_ seconds: Double) {
      left -= seconds
      if left <= 0 { turn() }
      // Low enough to swing round, not snap.
      speed += (toward - speed) * min(1, 0.9 * seconds)
      time += seconds
      blown += speed * seconds
    }

    /// How the air moves at a point: the gust, uneven across the page, and the eddies in it.
    func air(at point: CGPoint) -> (across: Double, down: Double) {
      let patch = 0.8 + 0.2 * sin((point.x - blown) * 0.008 + point.y * 0.004)
      return (
        speed * patch + Snow.eddy * sin(point.y * 0.013 + point.x * 0.005 + time * 0.9),
        Snow.eddy * sin(point.x * 0.011 - point.y * 0.006 + time * 1.3)
      )
    }
  }

  private(set) var size = CGSize.zero
  private(set) var flakes: [Flake] = []
  /// What the pointer has scraped off and is still in the air.
  private(set) var grains: [Grain] = []
  /// The air the pointer has stirred up, oldest first.
  private var puffs: [Puff] = []
  /// How deep the snow lies across the box, from its left side.
  private(set) var drift: [Double] = []
  private var wind = Wind()

  /// How wide each step across the drift is.
  static let step = 4.0
  /// The deepest it lies, in the middle. It thins towards the sides.
  private static let deepest = 26.0
  /// How many steps in from each side it takes to reach that.
  private static let shoulder = 28.0
  /// How far a landing flake spreads, in steps each way, so the pile grows smoothly.
  private static let spread = 5
  /// How much more snow a flake leaves than it looks, or the pile would take all day.
  private static let heap = 9.0
  private static let mostFlakes = 110
  /// How fast it melts, in points a second, so there is always room for more.
  private static let melt = 0.01
  /// How far around the pointer it scrapes.
  private static let scraper = 9.0
  private static let mostGrains = 220
  /// How much scraped snow, in square points, makes one grain.
  private static let grain = 22.0
  private static let gravity = 420.0
  /// The fastest the pointer throws a grain sideways.
  private static let hardest = 260.0
  /// How fast the air swirls, even between gusts. Slower than any flake falls, so none rise.
  private static let eddy = 10.0
  private static let mostPuffs = 100
  /// How far apart the pointer leaves puffs of air.
  private static let puffGap = 24.0
  private static let puffSize = 45.0
  /// How fast a puff widens, in points a second.
  private static let puffGrowth = 25.0
  /// How much of the pointer's speed each puff takes. They overlap, so together it is more.
  private static let stir = 0.08
  /// The fastest pointer that still makes a difference, in points a second.
  private static let fastestPointer = 1500.0
  /// How fast stirred air dies down.
  private static let calm = 1.1
  /// The fastest stirred air blows, however many puffs overlap.
  private static let strongestStir = 260.0

  private static func flake(width: Double, y: Double) -> Flake {
    let radius = Double.random(in: 0.8...2.4)
    // Larger ones look nearer, so they fall faster.
    return Flake(
      at: CGPoint(x: Double.random(in: 0...max(1, width)), y: y), radius: radius,
      fall: 18 + radius * 14 + Double.random(in: 0...8), sway: Double.random(in: 0...(2 * .pi)))
  }

  /// Fits it to a new size. What is already falling carries on, and any more comes from above.
  mutating func resize(to next: CGSize) {
    guard next != size, next.width > 0, next.height > 0 else { return }
    if size.width > 0 {
      for index in flakes.indices { flakes[index].at.x *= next.width / size.width }
    }
    size = next
    let count = min(Self.mostFlakes, Int((next.width * next.height / 9000).rounded()))
    flakes = Array(flakes.prefix(count))
    // Spread over a page's height, so it comes in steadily rather than all at once.
    while flakes.count < count {
      flakes.append(Self.flake(width: next.width, y: Double.random(in: -next.height ... -5)))
    }
  }

  /// How deep it can lie at a step, uneven so the top is not a ruled line.
  private static func room(at index: Int, of steps: Int) -> Double {
    let side = Double(min(index, steps - 1 - index))
    let uneven = 0.78 + 0.14 * sin(Double(index) * 0.23) + 0.08 * sin(Double(index) * 0.61)
    return deepest * sin(min(1, (side + 1) / shoulder) * .pi / 2) * uneven
  }

  /// The same drift across a box of another width.
  private func stretched(to steps: Int) -> [Double] {
    if drift.isEmpty { return Array(repeating: 0, count: steps) }
    return (0..<steps).map { index in
      let at = Double(index * (drift.count - 1)) / Double(max(1, steps - 1))
      let low = Int(at)
      let high = min(low + 1, drift.count - 1)
      return min(
        Self.room(at: index, of: steps), drift[low] + (drift[high] - drift[low]) * (at - Double(low)))
    }
  }

  /// Adds one flake's worth of snow, spread over its neighbours, as far as there is room.
  private mutating func settle(at index: Int, radius: Double) {
    for near in -Self.spread...Self.spread where drift.indices.contains(index + near) {
      let share = Double(Self.spread + 1 - abs(near)) / Double((Self.spread + 1) * (Self.spread + 1))
      drift[index + near] = min(
        Self.room(at: index + near, of: drift.count),
        drift[index + near] + radius * share * Self.heap)
    }
  }

  /// Scrapes off the snow the pointer passes through on its way from one point to another, down
  /// to the bottom of the pointer's reach. Passing over the top only skims it.
  mutating func scrape(from: CGPoint, to: CGPoint, on box: CGRect, in seconds: Double) {
    let thrown = max(
      -Self.hardest, min(Self.hardest, (to.x - from.x) / max(seconds, 1 / 120) * 0.4))
    // In short hops, so a quick sweep leaves no gaps.
    let hops = max(1, Int((hypot(to.x - from.x, to.y - from.y) / Self.step).rounded(.up)))
    for hop in 0...hops {
      let part = Double(hop) / Double(hops)
      let x = from.x + (to.x - from.x) * part
      let y = from.y + (to.y - from.y) * part
      let first = max(0, Int(((x - Self.scraper - box.minX) / Self.step).rounded(.down)))
      let last = min(
        drift.count - 1, Int(((x + Self.scraper - box.minX) / Self.step).rounded(.down)))
      guard first <= last else { continue }
      for index in first...last {
        let middle = box.minX + (Double(index) + 0.5) * Self.step
        let reach = max(0, Self.scraper * Self.scraper - (middle - x) * (middle - x)).squareRoot()
        let depth = drift[index]
        guard reach > 0, depth > 0, y - reach <= box.minY, y + reach >= box.minY - depth else {
          continue
        }
        let kept = min(depth, max(0, box.minY - y - reach))
        drift[index] = kept
        let loose = Int((depth - kept) * Self.step / Self.grain + Double.random(in: 0..<1))
        for _ in 0..<loose where grains.count < Self.mostGrains {
          grains.append(
            Grain(
              at: CGPoint(x: middle, y: box.minY - Double.random(in: kept...depth)),
              radius: Double.random(in: 0.7...1.9),
              across: thrown * Double.random(in: 0.4...1.1) + Double.random(in: -35...35),
              down: -Double.random(in: 20...120)))
        }
      }
    }
  }

  /// Stirs up the air along the pointer's way from one point to another.
  mutating func stir(from: CGPoint, to: CGPoint, in seconds: Double) {
    let distance = hypot(to.x - from.x, to.y - from.y)
    guard distance > 0 else { return }
    let speed = min(Self.fastestPointer, distance / max(seconds, 1 / 120))
    let hops = Int((distance / Self.puffGap).rounded(.up))
    // Shorter hops leave weaker puffs, so the same way stirs as much however many frames it takes.
    let strength = speed * Self.stir * (distance / Double(hops)) / Self.puffGap
    for hop in 1...hops {
      let part = Double(hop) / Double(hops)
      puffs.append(
        Puff(
          at: CGPoint(x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part),
          across: (to.x - from.x) / distance * strength,
          down: (to.y - from.y) / distance * strength))
    }
    puffs = puffs.suffix(Self.mostPuffs)
  }

  /// Carries stirred air along until it has died down.
  private mutating func stepPuffs(_ seconds: Double) {
    let kept = exp(-Self.calm * seconds)
    for index in puffs.indices {
      puffs[index].at.x += (puffs[index].across + wind.speed) * seconds
      puffs[index].at.y += puffs[index].down * seconds
      puffs[index].across *= kept
      puffs[index].down *= kept
      puffs[index].size += Self.puffGrowth * seconds
    }
    puffs.removeAll { hypot($0.across, $0.down) <= 0.3 }
  }

  /// How stirred air moves at a point.
  private func stirred(at point: CGPoint) -> (across: Double, down: Double, speed: Double) {
    var across = 0.0
    var down = 0.0
    for puff in puffs {
      let dx = (point.x - puff.at.x) / puff.size
      let dy = (point.y - puff.at.y) / puff.size
      let far = dx * dx + dy * dy
      if far > 12 { continue }
      let near = exp(-far / 2)
      // Air is pushed aside, not squeezed, so what goes forward in the middle comes back beside it.
      let curl = puff.across * dy - puff.down * dx
      across += (puff.across - curl * dy) * near
      down += (puff.down + curl * dx) * near
    }
    let speed = hypot(across, down)
    let limit = speed > Self.strongestStir ? Self.strongestStir / speed : 1
    return (across * limit, down * limit, speed * limit)
  }

  /// Moves everything on by `seconds`. It lands on `box`, and keeps its drift while there is none.
  mutating func step(on box: CGRect?, by seconds: Double) {
    let steps = box.map { max(1, Int(($0.width / Self.step).rounded(.up))) } ?? 0
    if box != nil, drift.count != steps { drift = stretched(to: steps) }
    wind.step(seconds)
    stepPuffs(seconds)
    grains = grains.compactMap { grain in
      var grain = grain
      let before = grain.at.y
      grain.down += Self.gravity * seconds
      grain.at.x += grain.across * seconds
      grain.at.y += grain.down * seconds
      if grain.at.y - grain.radius > size.height { return nil }
      if let box, grain.at.x >= box.minX, grain.at.x <= box.maxX, before <= box.minY,
        grain.at.y > box.minY
      {
        return nil
      }
      return grain
    }
    if box != nil { drift = drift.map { max(0, $0 - Self.melt * seconds) } }
    for index in flakes.indices { fall(index, on: box, by: seconds) }
  }

  private mutating func fall(_ index: Int, on box: CGRect?, by seconds: Double) {
    var flake = flakes[index]
    defer { flakes[index] = flake }
    let fresh = { [width = size.width] in Self.flake(width: width, y: Double.random(in: -30 ... -5)) }
    let before = flake.at
    flake.sway += seconds * 0.9
    let stirred = stirred(at: before)
    // Moving air catches it quickly. Once that is still, it coasts and goes back to falling.
    let caught = min(1, seconds * (1.2 + 6 * min(1, stirred.speed / 40)))
    flake.push += (stirred.across - flake.push) * caught
    flake.drop += (stirred.down - flake.drop) * caught
    let air = wind.air(at: before)
    // Larger ones look nearer, so the wind carries them further too.
    let carried = air.across * (0.6 + flake.radius * 0.25)
    flake.at.x += (sin(flake.sway) * 7 + flake.push + carried) * seconds
    flake.at.y += (flake.fall + flake.drop + air.down) * seconds
    if flake.at.y - flake.radius > size.height {
      flake = fresh()
      return
    }
    // Off one side and back in at the other.
    if flake.at.x < -5 { flake.at.x = size.width + 5 } else if flake.at.x > size.width + 5 {
      flake.at.x = -5
    }
    guard let box, flake.at.x >= box.minX, flake.at.x <= box.maxX, !drift.isEmpty else { return }
    let place = min(drift.count - 1, Int((flake.at.x - box.minX) / Self.step))
    guard flake.at.y >= box.minY - drift[place], flake.at.y <= box.maxY else { return }
    if before.y >= box.maxY {
      // Blown up against the underside.
      flake.at.y = box.maxY + flake.radius
      flake.drop = 0
    } else if before.y <= box.minY + Self.step {
      settle(at: place, radius: flake.radius)
      flake = fresh()
    } else if before.x <= box.minX || flake.at.x - box.minX < Self.step * 2 {
      // It blew into the side of the box, so it bounces off, or the box grew over it.
      flake.at.x = box.minX - flake.radius
      flake.push = -abs(wind.speed)
    } else if before.x >= box.maxX || box.maxX - flake.at.x < Self.step * 2 {
      flake.at.x = box.maxX + flake.radius
      flake.push = abs(wind.speed)
    } else {
      flake = fresh()
    }
  }
}
