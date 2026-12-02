import Foundation

/// v0.21.3: which "play this one-shot clip" request is still wanted while its frames are being decoded.
///
/// A clip that is not decoded yet (fidgets, reactions, tool clips are decoded lazily, off the main thread) is played
/// when the decode finishes. Everything that starts or replaces what the pet shows takes a new `token`; a decode that
/// finishes under an older token is discarded. The old bug was a *rest* change (the visitor's stay pose, quiet
/// mode, a pomodoro pose, a finished run) that took a token while a one-shot was still decoding, because nothing
/// said the pet was busy: the clip was dropped, its log line and sound still happened. `isPending` is that
/// "busy": a rest change waits for the clip like it waits for a playing one.
public struct PlayGate: Equatable {
    public private(set) var token = 0
    public private(set) var isPending = false

    public init() {}

    /// A newer animation (run, couple clip, rest pose, outfit change) replaces whatever was waiting.
    public mutating func supersede() {
        token += 1
        isPending = false
    }

    /// A one-shot is requested and waits for its decode; returns the token to hand back to `claim`.
    public mutating func wait() -> Int {
        supersede()
        isPending = true
        return token
    }

    /// The decode finished: true when `token` is still the wanted request (the clip starts now), false when something
    /// newer has replaced it since.
    public mutating func claim(_ token: Int) -> Bool {
        guard token == self.token, isPending else { return false }
        isPending = false
        return true
    }
}
