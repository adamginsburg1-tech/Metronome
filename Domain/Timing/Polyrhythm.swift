/// A cross rhythm (D-047): `notes` evenly spaced notes in the time of `beats`
/// tempo beats, started again on every bar line. 3 over 4 in 4/4 is three notes
/// a bar; 3 over 2 is a hemiola (six notes a bar, an accent on every third).
/// Mirrors `polyEventsIn` in web/src/timing.js.
public struct Polyrhythm: Sendable, Hashable {
    public static let range = 1...32
    public let notes: Int
    public let beats: Int

    public init(notes: Int, beats: Int) throws {
        guard Polyrhythm.range.contains(notes), Polyrhythm.range.contains(beats) else {
            throw TimingError.invalidPlan("cross rhythm \(notes) over \(beats) must use 1...\(Polyrhythm.range.upperBound)")
        }
        self.notes = notes
        self.beats = beats
    }
}

/// One cross-rhythm note.
public struct PolyHit: Sendable, Hashable {
    public let frame: Int64
    public let bar: Int
    /// Note within the bar (0 = on the bar line).
    public let index: Int
    /// 2 = first note of a cycle (accent), 1 = the rest.
    public let level: Int
    public let segmentIndex: Int
}
