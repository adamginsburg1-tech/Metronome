import XCTest
@testable import PocketDomain

/// Songs played from sections, with the same cases as web/test/timing.test.js (48 kHz here, seconds there).
final class SongFormTests: XCTestCase {
    func section(_ bars: Int, _ bpm: Int64, to end: Int64? = nil, meter: Meter = .fourFour, sub: Int = 1, name: String = "") throws -> FormSection {
        try FormSection(name: name, bars: bars, bpm: Rational(bpm), bpmEnd: end.map { Rational($0) }, meter: meter, subdivision: sub)
    }

    func testSectionsPlayOneAfterTheOther() throws {
        let form = try SongForm(sections: [section(2, 120), section(3, 240)])
        let plan = try form.plan(sampleRate: 48_000)
        XCTAssertEqual(plan.endFrame, 2 * 96_000 + 3 * 48_000)
        let frames = plan.events(in: 0..<336_000).map(\.frame)
        XCTAssertEqual(Array(frames.prefix(8)), (0..<8).map { Int64($0) * 24_000 })
        XCTAssertEqual(Array(frames[8..<12]), [192_000, 204_000, 216_000, 228_000])
        XCTAssertEqual(frames.count, 8 + 12)
        XCTAssertEqual(try SongForm(sections: [section(2, 120), section(3, 240), section(1, 100)]).starts, [0, 2, 5])
        XCTAssertEqual(plan.events(in: 192_000..<192_001).first?.level, .downbeat)
    }

    func testMeterChangesBetweenSections() throws {
        let form = try SongForm(sections: [section(1, 120), section(2, 120, meter: .threeFour)])
        let plan = try form.plan(sampleRate: 48_000)
        XCTAssertEqual(plan.endFrame, 96_000 + 2 * 72_000)
        let downbeats = plan.events(in: 0..<240_000).filter { $0.level == .downbeat }.map(\.frame)
        XCTAssertEqual(downbeats, [0, 96_000, 168_000])
    }

    func testARampStepsEveryBeatAndEndsOnItsLastTempo() throws {
        let form = try SongForm(sections: [section(2, 100, to: 160), section(1, 160)])
        let segments = try form.segments()
        XCTAssertEqual(segments.count, 9, "8 ramp beats, then the next section")
        let tempos = segments.prefix(8).map { $0.tempo.bpm.doubleValue }
        for (got, want) in zip(tempos, [100, 108.57, 117.14, 125.71, 134.29, 142.86, 151.43, 160]) { XCTAssertEqual(got, want, accuracy: 1e-9) }
        let plan = try form.plan(sampleRate: 48_000)
        XCTAssertEqual(plan.events(in: 0..<2_000_000).filter { $0.level == .downbeat }.map(\.bar), [0, 1, 2], "bar lines stay on whole bars")
        let all = plan.events(in: 0..<2_000_000).map(\.frame)
        XCTAssertEqual(all[all.count - 1] - all[all.count - 2], 18_000, "the next section starts at its own tempo (160 BPM)")
        XCTAssertGreaterThan(all[1] - all[0], all[7] - all[6], "the click speeds up through the ramp")
    }

    func testRampsInCompoundAndOddMetersAndRitardando() throws {
        let six8 = try SongForm(sections: [section(2, 60, to: 90, meter: .sixEight)])
        let segments = try six8.segments()
        XCTAssertEqual(segments.count, 4, "6/8 counts two dotted-quarter beats a bar")
        XCTAssertEqual(segments[0].tempo.beatUnit, .dottedQuarter)
        let seven = try Meter(7, 8, grouping: [2, 2, 3])
        let rit = try SongForm(sections: [section(2, 140, to: 100, meter: seven, sub: 2)]).plan(sampleRate: 48_000)
        XCTAssertEqual(rit.events(in: 0..<(rit.endFrame ?? 0)).count, 2 * 7 * 2)
    }

    func testCountInGapsAndWindowsNeverRepeatOrSkip() throws {
        let form = try SongForm(sections: [section(2, 120, to: 140), section(2, 90, sub: 2)])
        let plan = try form.plan(sampleRate: 48_000, countInBars: 1, gaps: .cycle(play: 1, mute: 1))
        let end = try XCTUnwrap(plan.endFrame)
        let whole = plan.events(in: 0..<end)
        var chunked: [ClickEvent] = []
        var start: Int64 = 0
        while start < end {
            let next = min(end, start + 8_303)
            chunked += plan.events(in: start..<next)
            start = next
        }
        XCTAssertEqual(chunked, whole)
        XCTAssertEqual(whole.first?.role, .countIn)
        XCTAssertTrue(whole.filter { $0.role == .music }.allSatisfy { (0..<4).contains($0.bar) })
        XCTAssertThrowsError(try SongForm(sections: []))
        XCTAssertThrowsError(try section(0, 120))
        XCTAssertThrowsError(try section(1, 400))
        XCTAssertNil(try section(1, 120, to: 120).bpmEnd, "a ramp to the same tempo is no ramp")
    }

    func testPlanFromALaterSectionAndSectionLookup() throws {
        let form = try SongForm(sections: [section(2, 120, name: "A"), section(3, 240, name: "B"), section(1, 100, name: "C")])
        XCTAssertEqual([0, 1, 2, 4, 5].map(form.sectionIndex(atBar:)), [0, 0, 1, 1, 2])
        let plan = try form.plan(from: 1, sampleRate: 48_000)
        XCTAssertEqual(plan.endFrame, 3 * 48_000 + 1 * 115_200)
        XCTAssertEqual(plan.events(in: 0..<1).first?.level, .downbeat)
    }

    // MARK: In the transport controller

    let delay: Int64 = 5_760

    func controller(_ sections: [FormSection]) throws -> TransportController {
        let setup = TransportSetup(pattern: try ClickPattern(meter: .fourFour), tempo: try Tempo(bpm: 120), countInMode: .off, form: try SongForm(sections: sections))
        var t = TransportController(setup: setup, sampleRate: 48_000)
        t.start()
        t.audioStarted(atFrame: 0)
        return t
    }

    func testControllerPlaysTheFormAndEndsTheSong() throws {
        var t = try controller([section(1, 240), section(2, 120)])
        let batch = try XCTUnwrap(t.schedule(through: delay + 1_000_000))
        XCTAssertEqual(t.songEndFrame, delay + 48_000 + 2 * 96_000)
        XCTAssertEqual(batch.frames.upperBound, delay + 1_000_000)
        XCTAssertEqual(batch.clicks.count, 4 + 8, "nothing sounds after the last bar")
        XCTAssertEqual(t.playingTempo(atFrame: delay)?.bpm, Rational(240))
        XCTAssertEqual(t.playingTempo(atFrame: delay + 60_000)?.bpm, Rational(120))
        XCTAssertEqual(t.playhead(atFrame: delay + 100)?.section, 0)
        XCTAssertEqual(t.playhead(atFrame: delay + 60_000)?.section, 1)
        XCTAssertEqual(t.songTick(atFrame: delay + 48_000 + 2 * 96_000 - 1), [])
        XCTAssertEqual(t.songTick(atFrame: delay + 48_000 + 2 * 96_000), [.silence, .releaseAudio])
        XCTAssertEqual(t.state, .idle)
        XCTAssertEqual(t.notice, .songFinished)
        XCTAssertEqual(t.notice?.message, "Song finished.")
    }

    func testTempoAndPatternChangesAreIgnoredWhileTheFormPlays() throws {
        var t = try controller([section(2, 120)])
        let first = try XCTUnwrap(t.schedule(through: delay + 1)).clicks
        t.setTempo(try Tempo(bpm: 90))
        t.setPattern(try ClickPattern(meter: .threeFour))
        XCTAssertNil(t.pending)
        let rest = try XCTUnwrap(t.schedule(through: delay + 200_000)).clicks
        XCTAssertEqual(first.count + rest.count, 8, "still two bars of 4/4 at 120 BPM")
        XCTAssertEqual(rest.last?.frame, delay + 7 * 24_000)
    }

    func testResumeContinuesFromTheStartOfTheSectionThatWasPlaying() throws {
        var t = try controller([section(2, 240, name: "One"), section(3, 240, name: "Two")])
        _ = t.schedule(through: delay + 150_000)
        t.pause(atFrame: delay + 2 * 48_000 + 10_000)                // a little way into section "Two"
        t.resume()
        t.audioStarted(atFrame: 1_000_000)
        let head = try XCTUnwrap(t.playhead(atFrame: 1_000_000 + delay + 100))
        XCTAssertEqual(head.section, 1)
        XCTAssertEqual(head.bar, 3, "Section Two starts at bar 3 of the song")
        XCTAssertEqual(t.songEndFrame, 1_000_000 + delay + 3 * 48_000)
    }
}
