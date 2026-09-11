/** Host-owned availability guard shared by every speech runtime entrypoint. */
let assertRuntimeAvailable;
/** Installs the process-lifecycle availability guard owned by the OpenClaw host. */
export function setSpeechRuntimeAvailabilityGuard(guard) {
    assertRuntimeAvailable = guard;
}
/** Throws the host's typed unavailable error when speech is configured cold. */
export function assertSpeechRuntimeAvailable() {
    assertRuntimeAvailable?.();
}
/** Returns false only when the installed host guard rejects speech execution. */
export function isSpeechRuntimeAvailable() {
    try {
        assertSpeechRuntimeAvailable();
        return true;
    }
    catch {
        return false;
    }
}
