import XCTest
@testable import PocketDomain

/// Custom meters: ids and grouping suggestions, with the same cases as web/test/timing.test.js.
final class MeterIdentifierTests: XCTestCase {
    func testIdentifierRoundTrip() throws {
        let meter = try Meter(7, 16, grouping: [3, 2, 2])
        XCTAssertEqual(meter.identifier, "c:7/16:3+2+2")
        XCTAssertEqual(Meter(identifier: "c:7/16:3+2+2"), meter)
        XCTAssertEqual(try Meter(5, 8).identifier, "c:5/8:2+3", "no grouping gives the usual one")
        let widest = try Meter(32, 32, grouping: Array(repeating: 1, count: 32))
        XCTAssertEqual(Meter(identifier: widest.identifier), widest)
    }

    func testRejectsNonsense() {
        for bad in ["7/8", "c:7/8", "c:7/8:2+2", "c:7/8:2+2+4", "c:7/5:2+2+3", "c:0/4:", "c:33/4:33", "c:7/8:2++5", "c:7/8:0+7", "x:7/8:2+2+3", "", "c:+7/8:2+2+3", "c:7/8:2+2+3:x", "c:١/8:1"] {
            XCTAssertNil(Meter(identifier: bad), bad)
        }
    }

    func testCustomMeterPlaysWithItsGroupingAndBeatUnit() throws {
        let meter = try Meter(11, 16, grouping: [3, 3, 3, 2])
        XCTAssertEqual(meter.description, "11/16 (3+3+3+2)")
        XCTAssertEqual(meter.groupStarts, [0, 3, 6, 9])
        XCTAssertEqual(meter.defaultBeatUnit, NoteValue(Rational(1, 16)))
        // 200 sixteenth-note beats a minute = 0.3 s = 14 400 frames per beat at 48 kHz, a click on each half beat.
        let pattern = try ClickPattern(meter: meter, subdivision: 2)
        let plan = try PlaybackPlan.click(pattern: pattern, tempo: Tempo(bpm: 200, beatUnit: meter.defaultBeatUnit), sampleRate: 48_000)
        let events = plan.events(in: 0..<57_600)
        XCTAssertEqual(events.count, 8)
        XCTAssertEqual(events.map(\.frame), (0..<8).map { Int64($0) * 7_200 })
        XCTAssertEqual(events.filter { $0.subdivision == 0 }.count, 4)
    }

    func testGroupingSuggestions() throws {
        func names(_ n: Int, _ d: Int = 8) -> [String] {
            Meter.groupingSuggestions(numerator: n, denominator: d).map { $0.map(String.init).joined(separator: "+") }
        }
        for n in [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 16, 17, 25, 32] {
            XCTAssertTrue(Meter.groupingSuggestions(numerator: n, denominator: 8).allSatisfy { $0.reduce(0, +) == n }, "sums for \(n)")
        }
        XCTAssertEqual(Array(names(7).prefix(2)), ["1+1+1+1+1+1+1", "2+2+3"])
        XCTAssertEqual(Set(names(7)), ["1+1+1+1+1+1+1", "2+2+3", "2+3+2", "3+2+2"])
        XCTAssertEqual(names(4, 4), ["1+1+1+1", "2+2"])
        XCTAssertTrue(names(5).contains("3+2") && names(5).contains("2+3"))
        XCTAssertTrue(names(8).contains("3+3+2") && names(8).contains("2+3+3") && names(8).contains("4+4"))
        XCTAssertLessThanOrEqual(names(32).count, 10)
        XCTAssertEqual(Set(names(32)).count, names(32).count)
        // Same order as the web test page (timing.js).
        XCTAssertEqual(names(7), ["1+1+1+1+1+1+1", "2+2+3", "3+2+2", "2+3+2"])
    }
}
