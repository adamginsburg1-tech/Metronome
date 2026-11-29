import XCTest
@testable import PocketDomain

/// Cross rhythms, with the same cases as web/test/timing.test.js (48 kHz here, seconds there).
final class PolyrhythmTests: XCTestCase {
    func plan(_ meter: Meter, bpm: Double, beatUnit: NoteValue? = nil, countIn: Int = 0, gaps: GapPattern = .off) throws -> PlaybackPlan {
        try PlaybackPlan.click(
            pattern: ClickPattern(meter: meter),
            tempo: Tempo(bpm: bpm, beatUnit: beatUnit ?? meter.defaultBeatUnit),
            countInBars: countIn, sampleRate: 48_000, gaps: gaps
        )
    }

    func testThreeOverFour() throws {
        let hits = try plan(.fourFour, bpm: 120).polyHits(in: 0..<192_000, poly: Polyrhythm(notes: 3, beats: 4))
        XCTAssertEqual(hits.map(\.frame), [0, 32_000, 64_000, 96_000, 128_000, 160_000])
        XCTAssertEqual(hits.map(\.bar), [0, 0, 0, 1, 1, 1])
        XCTAssertEqual(hits.map(\.level), [2, 1, 1, 2, 1, 1])
    }

    func testThreeOverTwoIsAHemiola() throws {
        let hits = try plan(.fourFour, bpm: 120).polyHits(in: 0..<96_000, poly: Polyrhythm(notes: 3, beats: 2))
        XCTAssertEqual(hits.map(\.frame), [0, 16_000, 32_000, 48_000, 64_000, 80_000])
        XCTAssertEqual(hits.map(\.level), [2, 1, 1, 2, 1, 1])
        XCTAssertEqual(hits.map(\.index), [0, 1, 2, 3, 4, 5])
    }

    func testWindowsNeverRepeatOrSkip() throws {
        let p = try plan(Meter(7, 8, grouping: [2, 2, 3]), bpm: 180, countIn: 1)
        let poly = try Polyrhythm(notes: 5, beats: 3)
        let whole = p.polyHits(in: 0..<1_440_000, poly: poly)
        var chunked: [PolyHit] = []
        var start: Int64 = 0
        while start < 1_440_000 {
            let end = min(1_440_000, start + 6_577)
            chunked += p.polyHits(in: start..<end, poly: poly)
            start = end
        }
        XCTAssertEqual(chunked, whole)
        XCTAssertGreaterThan(whole.count, 20)
    }

    func testSilentInCountInAndGapBars() throws {
        let p = try plan(.fourFour, bpm: 120, countIn: 1, gaps: .cycle(play: 1, mute: 1))
        let hits = p.polyHits(in: 0..<480_000, poly: try Polyrhythm(notes: 3, beats: 4))
        XCTAssertEqual(Set(hits.map(\.bar)), [0, 2])
        XCTAssertTrue(hits.allSatisfy { $0.frame >= 96_000 })
    }

    func testFollowsATempoChange() throws {
        let changed = try plan(.fourFour, bpm: 120).changingTempo(to: Tempo(bpm: 60), fromBar: 1)
        let hits = changed.polyHits(in: 0..<288_000, poly: try Polyrhythm(notes: 4, beats: 4))
        XCTAssertEqual(hits.map(\.frame), [0, 24_000, 48_000, 72_000, 96_000, 144_000, 192_000, 240_000])
    }

    func testCompoundMetersCountTheDottedBeat() throws {
        let hits = try plan(.sixEight, bpm: 60).polyHits(in: 0..<192_000, poly: Polyrhythm(notes: 3, beats: 2))
        XCTAssertEqual(hits.map(\.frame), [0, 32_000, 64_000, 96_000, 128_000, 160_000])
    }

    func testCutOffCycleAtTheBarEnd() throws {
        let p = try plan(Meter(7, 8, grouping: [2, 2, 3]), bpm: 120)
        let poly = try Polyrhythm(notes: 3, beats: 2)
        let bar = p.polyHits(in: 0..<168_000, poly: poly)
        XCTAssertEqual(bar.count, 11)
        XCTAssertEqual(bar.prefix(4).map(\.level), [2, 1, 1, 2])
        XCTAssertEqual(bar.last?.frame, 160_000)
        XCTAssertEqual(p.polyHits(in: 168_000..<176_000, poly: poly).first?.index, 0, "the next bar starts a fresh cycle")
    }

    func testRejectsOutOfRange() {
        XCTAssertThrowsError(try Polyrhythm(notes: 0, beats: 4))
        XCTAssertThrowsError(try Polyrhythm(notes: 3, beats: 33))
    }
}
