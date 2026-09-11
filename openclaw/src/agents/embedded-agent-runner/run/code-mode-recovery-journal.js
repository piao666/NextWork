const recoveryFacts = new WeakMap();
/** Bind host-only execution facts to the nested activity recorded for that exact call. */
export function registerCodeModeRecoveryJournalEntry(activity, entry) {
    recoveryFacts.set(activity, entry);
}
export function readCodeModeRecoveryJournalEntry(activity) {
    return recoveryFacts.get(activity);
}
