import XCTest
@testable import PocketDomain

/// Bar-based tempo trainer, with the same cases as web/test/timing.test.js (D-048).
final class TempoTrainerTests: XCTestCase {
    func run(step: Int64, target: Int64, end: TempoTrainer.End, start: Int64, count: Int) throws -> [String] {
        let trainer = try TempoTrainer(everyBars: 1, step: Rational(step), target: Rational(target), end: end)
        var state = TempoTrainer.State(bpm: Rational(start))
        var out: [String] = []
        for _ in 0..<count {
            let next = trainer.next(from: state, base: Rational(start))
            state = next.state
            out.append(next.stop ? "stop" : String(next.state.bpm.numerator))
        }
        return out
    }

    func testStepsUpAndHolds() throws {
        XCTAssertEqual(try run(step: 5, target: 120, end: .hold, start: 100, count: 7), ["105", "110", "115", "120", "120", "120", "120"])
        let trainer = try TempoTrainer(everyBars: 4, step: Rational(5), target: Rational(120))
        XCTAssertTrue(trainer.next(from: .init(bpm: Rational(120)), base: Rational(100)).held)
    }

    func testNeverOvershoots() throws {
        XCTAssertEqual(try run(step: 15, target: 120, end: .hold, start: 100, count: 4), ["115", "120", "120", "120"])
        XCTAssertEqual(try run(step: -15, target: 80, end: .hold, start: 100, count: 4), ["85", "80", "80", "80"])
    }

    func testSlowsDown() throws {
        XCTAssertEqual(try run(step: -10, target: 90, end: .hold, start: 120, count: 5), ["110", "100", "90", "90", "90"])
    }

    func testStopsAfterABlockAtTheTarget() throws {
        XCTAssertEqual(try run(step: 10, target: 120, end: .stop, start: 100, count: 5), ["110", "120", "stop", "stop", "stop"])
    }

    func testBounces() throws {
        XCTAssertEqual(try run(step: 10, target: 120, end: .bounce, start: 100, count: 9), ["110", "120", "110", "100", "110", "120", "110", "100", "110"])
        XCTAssertEqual(try run(step: -10, target: 80, end: .bounce, start: 100, count: 6), ["90", "80", "90", "100", "90", "80"])
        XCTAssertEqual(try run(step: 15, target: 120, end: .bounce, start: 100, count: 6), ["115", "120", "105", "100", "115", "120"])
    }

    func testCarriesOnFromATempoSetByHand() throws {
        let trainer = try TempoTrainer(everyBars: 2, step: Rational(5), target: Rational(150))
        XCTAssertEqual(trainer.next(from: .init(bpm: Rational(133)), base: Rational(120)).state.bpm, Rational(138))
        XCTAssertEqual(trainer.next(from: .init(bpm: Rational(149)), base: Rational(120)).state.bpm, Rational(150))
        XCTAssertTrue(trainer.next(from: .init(bpm: Rational(170)), base: Rational(120)).held, "already past the target")
        XCTAssertFalse(trainer.isAhead(of: Rational(150)))
        XCTAssertThrowsError(try TempoTrainer(everyBars: 0, step: Rational(5), target: Rational(150)))
        XCTAssertThrowsError(try TempoTrainer(everyBars: 4, step: .zero, target: Rational(150)))
        XCTAssertThrowsError(try TempoTrainer(everyBars: 4, step: Rational(5), target: Rational(400)))
    }

    // MARK: In the transport controller (48 kHz, start delay 5 760 frames)

    let delay: Int64 = 5_760

    func controller(bpm: Int64, every: Int, step: Int64, target: Int64, end: TempoTrainer.End) throws -> TransportController {
        let trainer = try TempoTrainer(everyBars: every, step: Rational(step), target: Rational(target), end: end)
        let setup = TransportSetup(pattern: try ClickPattern(meter: .fourFour), tempo: try Tempo(bpm: Rational(bpm)), countInMode: .off, trainer: trainer)
        var t = TransportController(setup: setup, sampleRate: 48_000)
        t.start()
        t.audioStarted(atFrame: 0)
        return t
    }

    func testTempoStepsLandOnBarLines() throws {
        // 240 BPM = 12 000 frames a beat; +20 every 2 bars toward 280, then hold.
        var t = try controller(bpm: 240, every: 2, step: 20, target: 280, end: .hold)
        let clicks = try XCTUnwrap(t.schedule(through: delay + 400_000)).clicks
        let bar2 = clicks.filter { $0.bar == 2 }.map(\.frame)
        // 260 BPM = 11 076.923… frames a beat, from the start of bar 2 (8 beats in).
        XCTAssertEqual(bar2, [96_000, 107_077, 118_154, 129_231].map { $0 + delay })
        XCTAssertEqual(clicks.filter { $0.bar == 4 }.first?.frame, 184_615 + delay, "bar 4 starts after 8 beats at 260")
        XCTAssertEqual(t.trainerChanges.map(\.bar), [2, 4])
        XCTAssertEqual(t.trainerChanges.map(\.tempo.bpm), [Rational(260), Rational(280)])
        XCTAssertEqual(t.tempo(atFrame: delay).bpm, Rational(240))
        XCTAssertEqual(t.tempo(atFrame: delay + 100_000).bpm, Rational(260))
        XCTAssertEqual(t.tempo(atFrame: delay + 399_000).bpm, Rational(280))
        XCTAssertEqual(t.setup.tempo.bpm, Rational(240), "the start tempo is kept for Stop")
    }

    func testChunkedSchedulingGivesTheSameClicks() throws {
        var whole = try controller(bpm: 240, every: 2, step: 20, target: 280, end: .hold)
        let all = try XCTUnwrap(whole.schedule(through: delay + 500_000)).clicks
        var chunked = try controller(bpm: 240, every: 2, step: 20, target: 280, end: .hold)
        var clicks: [ClickEvent] = []
        var horizon: Int64 = 0
        while horizon < delay + 500_000 {
            horizon = min(delay + 500_000, horizon + 3_331)
            clicks += try XCTUnwrap(chunked.schedule(through: horizon)).clicks
        }
        XCTAssertEqual(clicks, all)
    }

    func testStopAtTargetEndsOnABarLine() throws {
        // 240 → 260 (target) after 2 bars; 2 bars at 260, then stop on the bar line.
        var t = try controller(bpm: 240, every: 2, step: 20, target: 260, end: .stop)
        let batch = try XCTUnwrap(t.schedule(through: delay + 1_000_000))
        let stopFrame = try XCTUnwrap(t.trainerStopFrame)
        XCTAssertEqual(stopFrame, delay + 184_615, "after 2 bars at 240 and 2 bars at 260")
        XCTAssertEqual(batch.frames.upperBound, stopFrame, "nothing is scheduled past the stop")
        XCTAssertTrue(batch.clicks.allSatisfy { $0.frame < stopFrame })
        XCTAssertEqual(t.trainerTick(atFrame: stopFrame - 1), [])
        XCTAssertEqual(t.trainerTick(atFrame: stopFrame), [.silence, .releaseAudio])
        XCTAssertEqual(t.state, .idle)
        XCTAssertEqual(t.notice, .trainerFinished(bpm: Rational(260), start: Rational(240)))
        XCTAssertEqual(t.notice?.message, "Trainer finished at 260 BPM. Tempo back to 240.")
        XCTAssertEqual(t.setup.tempo.bpm, Rational(240))
        XCTAssertTrue(t.trainerChanges.isEmpty)
    }

    func testAHandSetTempoBecomesTheNewStart() throws {
        var t = try controller(bpm: 120, every: 2, step: 10, target: 200, end: .hold)
        _ = t.schedule(through: delay + 1)
        t.nudgeTempo(by: 5)                                       // 125 by hand, landing on the next click
        _ = t.schedule(through: delay + 300_000)
        XCTAssertEqual(t.setup.tempo.bpm, Rational(125))
        XCTAssertEqual(t.trainerChanges.first?.tempo.bpm, Rational(135), "steps on from 125")
    }

    func testResumeCarriesOnFromTheTempoReached() throws {
        var t = try controller(bpm: 240, every: 2, step: 20, target: 280, end: .hold)
        _ = t.schedule(through: delay + 150_000)                  // past the first step
        t.pause(atFrame: delay + 140_000)
        t.resume()
        t.audioStarted(atFrame: 1_000_000)
        let first = try XCTUnwrap(t.schedule(through: 1_000_000 + delay + 30_000)).clicks.prefix(2).map(\.frame)
        XCTAssertEqual(first[1] - first[0], 11_077, "resumes at 260 BPM (11 076.9 frames a beat), not 240")
        XCTAssertEqual(t.setup.tempo.bpm, Rational(240))
    }

    func testNoTrainerWhenTheTargetIsBehindTheStart() throws {
        var t = try controller(bpm: 240, every: 1, step: 10, target: 200, end: .hold)
        _ = t.schedule(through: delay + 300_000)
        XCTAssertTrue(t.trainerChanges.isEmpty)
    }

    func testStopForgetsTheRun() throws {
        var t = try controller(bpm: 240, every: 1, step: 10, target: 280, end: .hold)
        _ = t.schedule(through: delay + 100_000)
        XCTAssertFalse(t.trainerChanges.isEmpty)
        t.stop()
        XCTAssertTrue(t.trainerChanges.isEmpty)
    }
}
