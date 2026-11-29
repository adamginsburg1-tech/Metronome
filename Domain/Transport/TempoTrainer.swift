/// The bar-based tempo trainer (D-048): every `everyBars` bars the tempo moves `step` BPM
/// toward `target`, always on a bar line. At the target it holds, stops, or turns back.
/// Mirrors `trainerNext` in web/src/timing.js.
public struct TempoTrainer: Sendable, Hashable {
    public enum End: String, Sendable, Hashable, Codable, CaseIterable {
        /// Keep playing at the target.
        case hold
        /// Play one more block of bars at the target, then stop on a bar line.
        case stop
        /// Step back to the starting tempo, then forward again.
        case bounce
    }

    /// Where the run is: the tempo and which way it is heading.
    public struct State: Sendable, Hashable {
        public var bpm: Rational
        /// +1 heading for the target, -1 heading back to the start (bounce).
        public var direction: Int
        public init(bpm: Rational, direction: Int = 1) {
            self.bpm = bpm
            self.direction = direction
        }
    }

    /// What happens on the next bar line.
    public struct Step: Sendable, Hashable {
        public let state: State
        public let stop: Bool
        /// At the target with nothing more to do.
        public let held: Bool
    }

    public let everyBars: Int
    /// Signed BPM per step: positive speeds up, negative slows down. Never zero.
    public let step: Rational
    public let target: Rational
    public let end: End

    public init(everyBars: Int, step: Rational, target: Rational, end: End = .hold) throws {
        guard (1...64).contains(everyBars) else { throw TimingError.invalidPlan("trainer bars per step \(everyBars) must be 1...64") }
        guard step != .zero else { throw TimingError.invalidPlan("trainer needs a non-zero step") }
        guard Tempo.supportedRange.contains(target) else { throw TimingError.tempoOutOfRange(target) }
        self.everyBars = everyBars
        self.step = step
        self.target = target
        self.end = end
    }

    private var sign: Rational { step > .zero ? .one : -Rational.one }

    /// True when the target lies ahead of `base` in the training direction (otherwise there is nothing to do).
    public func isAhead(of base: Rational) -> Bool { (target - base) * sign > .zero }

    /// One step, taken on a bar line. Steps never overshoot the target (or the start, going
    /// back). Working from the current tempo means a tempo set by hand is just the new place to step from.
    public func next(from state: State, base: Rational) -> Step {
        let f = sign
        func reached(_ bpm: Rational) -> Bool { (bpm - target) * f >= .zero }
        func atStart(_ bpm: Rational) -> Bool { (bpm - base) * f <= .zero }
        func forward(_ bpm: Rational) -> Rational {
            let n = bpm + step
            return (n - target) * f > .zero ? target : n
        }
        var direction = state.direction
        if direction >= 0 {
            if !reached(state.bpm) { return Step(state: State(bpm: forward(state.bpm)), stop: false, held: false) }
            if end == .stop { return Step(state: State(bpm: state.bpm), stop: true, held: false) }
            if end != .bounce { return Step(state: State(bpm: state.bpm), stop: false, held: true) }
            direction = -1
        }
        if atStart(state.bpm) { return Step(state: State(bpm: forward(state.bpm)), stop: false, held: false) }
        let back = state.bpm - step
        return Step(state: State(bpm: (back - base) * f < .zero ? base : back, direction: -1), stop: false, held: false)
    }
}
