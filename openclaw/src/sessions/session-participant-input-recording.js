import { sessionParticipantInput, } from "./session-participant-input.js";
import { recordSessionParticipantBestEffort } from "./session-participant-recording.js";
/** Call only after admission and final target selection; never creates a session to count input. */
export function recordAcceptedSessionParticipantInput(ctx, target) {
    for (const input of ctx[sessionParticipantInput] ?? []) {
        if (!input.recorded) {
            input.recorded = true;
            recordSessionParticipantBestEffort({
                ...target,
                identity: input.identity,
                promptedAt: input.promptedAt,
            });
        }
    }
}
