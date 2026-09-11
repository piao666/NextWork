const UNCOLLECTED_TERMINAL_RETENTION_MS = 5 * 60 * 1000;
/** Creates the in-memory tracker used for active Gateway wizard sessions. */
export function createWizardSessionTracker(options) {
    const wizardSessions = new Map();
    const terminalSince = new Map();
    const now = options?.now ?? Date.now;
    const findRunningWizard = () => {
        for (const [id, session] of wizardSessions) {
            if (!session.isSettled()) {
                terminalSince.delete(id);
                return id;
            }
            const observedAt = terminalSince.get(id);
            if (observedAt === undefined) {
                terminalSince.set(id, now());
            }
            else if (now() - observedAt >= UNCOLLECTED_TERMINAL_RETENTION_MS) {
                // Keep a terminal result long enough for its original client to collect
                // it; later starts may reap only an abandoned retained result.
                wizardSessions.delete(id);
                terminalSince.delete(id);
            }
        }
        return null;
    };
    const purgeWizardSession = (id) => {
        const session = wizardSessions.get(id);
        if (!session) {
            return;
        }
        if (!session.isSettled()) {
            return;
        }
        wizardSessions.delete(id);
        terminalSince.delete(id);
    };
    return { wizardSessions, findRunningWizard, purgeWizardSession };
}
