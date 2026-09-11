/** Creates callbacks that update lifecycle flags for persistence decisions. */
export function createAgentAttemptLifecycleCallbacks(state, onRuntimeTurnStarted) {
    return {
        onUserMessagePersisted: () => {
            state.currentTurnUserMessagePersisted = true;
        },
        onAgentEvent: (evt) => {
            if (evt.stream !== "lifecycle" || typeof evt.data?.phase !== "string") {
                return;
            }
            if (evt.data.phase === "start") {
                // A same-candidate retry replaces deferred terminal state from the
                // preceding attempt; retaining it would abort a recovered run.
                state.lifecycleError = undefined;
                state.lifecycleFinishing = false;
                state.lifecycleEnded = false;
                return onRuntimeTurnStarted?.();
            }
            if (typeof evt.data.error === "string" && evt.data.error.trim()) {
                state.lifecycleError = evt.data.error;
            }
            // Finishing means output ended but transcript/session persistence may still
            // need to run; end/error means the runtime lifecycle is complete.
            if (evt.data.phase === "finishing") {
                state.lifecycleFinishing = true;
                return;
            }
            if (evt.data.phase === "end" || evt.data.phase === "error") {
                state.lifecycleEnded = true;
            }
        },
    };
}
