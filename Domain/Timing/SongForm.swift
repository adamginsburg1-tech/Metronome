/// One section of a song form (D-050): its own bars, tempo, meter and subdivision. With
/// `bpmEnd` the tempo ramps from `bpm` on the first beat to `bpmEnd` on the last, a step every beat.
public struct FormSection: Sendable, Hashable {
    public static let maxBars = 256
    public let name: String
    public let bars: Int
    public let bpm: Rational
    public let bpmEnd: Rational?
    public let meter: Meter
    public let subdivision: Int

    public init(name: String = "", bars: Int, bpm: Rational, bpmEnd: Rational? = nil, meter: Meter, subdivision: Int = 1) throws {
        guard (1...FormSection.maxBars).contains(bars) else { throw TimingError.invalidPlan("a section needs 1...\(FormSection.maxBars) bars, got \(bars)") }
        guard Tempo.supportedRange.contains(bpm) else { throw TimingError.tempoOutOfRange(bpm) }
        if let bpmEnd, !Tempo.supportedRange.contains(bpmEnd) { throw TimingError.tempoOutOfRange(bpmEnd) }
        guard ClickPattern.supportedSubdivisions.contains(subdivision) else { throw TimingError.invalidSubdivision(subdivision) }
        self.name = name
        self.bars = bars
        self.bpm = bpm
        self.bpmEnd = bpmEnd == bpm ? nil : bpmEnd
        self.meter = meter
        self.subdivision = subdivision
    }
}

/// A song played from sections, one after the other. Mirrors `formSegments` / `formPlan` in web/src/timing.js.
public struct SongForm: Sendable, Hashable {
    public let sections: [FormSection]

    public init(sections: [FormSection]) throws {
        guard !sections.isEmpty else { throw TimingError.invalidPlan("a song form needs at least one section") }
        self.sections = sections
    }

    /// First bar (0-based, music bars) of each section.
    public var starts: [Int] {
        var bar = 0
        return sections.map { section in defer { bar += section.bars }; return bar }
    }

    public var totalBars: Int { sections.reduce(0) { $0 + $1.bars } }

    /// Index of the section that bar `bar` (0-based, from the top of the song) belongs to.
    public func sectionIndex(atBar bar: Int) -> Int {
        let starts = self.starts
        var index = 0
        while index + 1 < starts.count && starts[index + 1] <= bar { index += 1 }
        return index
    }

    /// Finite music segments for the sections from `from` on; each starts on a bar line.
    public func segments(from first: Int = 0, swing: Int = 50) throws -> [PlaybackSegment] {
        var out: [PlaybackSegment] = []
        for section in sections[first...] {
            let pattern = try ClickPattern(meter: section.meter, subdivision: section.subdivision, swing: swing)
            let unit = section.meter.defaultBeatUnit
            guard let end = section.bpmEnd else {
                out.append(PlaybackSegment(pattern: pattern, tempo: try Tempo(bpm: section.bpm, beatUnit: unit), bars: section.bars))
                continue
            }
            let beatsPerBar = Int((section.meter.barLength / unit.wholeNotes).numerator)
            let perBeat = pattern.eventsPerBar / beatsPerBar
            let beats = section.bars * beatsPerBar
            var run: (bpm: Rational, events: Int)?
            func flush() throws {
                if let run { out.append(PlaybackSegment(pattern: pattern, tempo: try Tempo(bpm: run.bpm, beatUnit: unit), events: run.events)) }
            }
            for i in 0..<beats {
                var bpm = section.bpm
                if beats > 1 {
                    let raw = section.bpm + Rational(Int64(i)) * (end - section.bpm) / Rational(Int64(beats - 1))
                    bpm = Rational((raw * Rational(100)).roundedHalfUp, 100)
                }
                if let current = run, current.bpm == bpm { run = (bpm, current.events + perBeat) }
                else { try flush(); run = (bpm, perBeat) }
            }
            try flush()
        }
        return out
    }

    /// Count-in (in the first played section's meter and tempo) followed by the sections; finite.
    public func plan(from first: Int = 0, sampleRate: Int, countInBars: Int = 0, startFrame: Int64 = 0, gaps: GapPattern = .off, swing: Int = 50) throws -> PlaybackPlan {
        var segments: [PlaybackSegment] = []
        let lead = sections[first]
        if countInBars > 0 {
            segments.append(PlaybackSegment(
                pattern: try ClickPattern(meter: lead.meter, subdivision: 1),
                tempo: try Tempo(bpm: lead.bpm, beatUnit: lead.meter.defaultBeatUnit), bars: countInBars, role: .countIn
            ))
        }
        segments += try self.segments(from: first, swing: swing)
        return try PlaybackPlan(sampleRate: sampleRate, segments: segments, startFrame: startFrame, gaps: gaps)
    }
}
