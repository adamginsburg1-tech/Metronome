/// A meter that describes itself in an id, e.g. `c:7/16:3+2+2`, so a preset,
/// routine or groove can hold a custom meter without a lookup table.
/// Mirrors `customMeterId` / `parseCustomMeterId` in web/src/timing.js.
extension Meter {
    /// `c:<numerator>/<denominator>:<group>+<group>…`
    public var identifier: String {
        "c:\(numerator)/\(denominator):" + grouping.map(String.init).joined(separator: "+")
    }

    /// Nil unless `identifier` is a well-formed id for a valid meter.
    public init?(identifier: String) {
        func number(_ text: Substring) -> Int? {
            guard (1...2).contains(text.count), text.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
            return Int(text)
        }
        let parts = identifier.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == "c" else { return nil }
        let bars = parts[1].split(separator: "/", omittingEmptySubsequences: false)
        guard bars.count == 2, let numerator = number(bars[0]), let denominator = number(bars[1]) else { return nil }
        let groups = parts[2].split(separator: "+", omittingEmptySubsequences: false).map(number)
        guard groups.allSatisfy({ $0 != nil }) else { return nil }
        guard let meter = try? Meter(numerator, denominator, grouping: groups.compactMap { $0 }) else { return nil }
        self = meter
    }

    /// Groupings worth offering for `numerator` beats, in the same order as
    /// `groupingSuggestions` in timing.js: every beat alone, the usual one, equal
    /// groups, threes first / last, then every mix of 2s and 3s.
    public static func groupingSuggestions(numerator: Int, denominator: Int, limit: Int = 10) -> [[Int]] {
        var result: [[Int]] = []
        var seen = Set<[Int]>()
        func add(_ grouping: [Int]) {
            guard grouping.reduce(0, +) == numerator, !grouping.contains(where: { $0 < 1 }), seen.insert(grouping).inserted else { return }
            result.append(grouping)
        }
        add(Array(repeating: 1, count: numerator))
        add(defaultGrouping(numerator: numerator, denominator: denominator))
        if numerator > 2 {
            for size in 2..<numerator where numerator % size == 0 { add(Array(repeating: size, count: numerator / size)) }
        }
        let threes = numerator / 3
        let rest = numerator - threes * 3
        let tail: [Int] = rest == 0 ? [] : rest == 2 ? [2] : threes >= 1 ? [2, 2] : [1]
        let body = Array(repeating: 3, count: rest == 1 && threes >= 1 ? threes - 1 : threes)
        add(body + tail)
        add(tail + body)
        func walk(_ left: Int, _ current: inout [Int]) {
            if result.count >= limit { return }
            if left == 0 { add(current); return }
            for size in [2, 3] where left >= size {
                current.append(size)
                walk(left - size, &current)
                current.removeLast()
            }
        }
        var current: [Int] = []
        walk(numerator, &current)
        return Array(result.prefix(limit))
    }
}
