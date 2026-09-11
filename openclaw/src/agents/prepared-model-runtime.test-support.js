/** Clears prepared model owners when the production module is loaded in this test worker. */
export function resetPreparedModelRuntimeSnapshotsForTest() {
    const api = globalThis[Symbol.for("openclaw.preparedModelRuntimeTestApi")];
    api?.resetPreparedModelRuntimeSnapshotsForTest();
}
