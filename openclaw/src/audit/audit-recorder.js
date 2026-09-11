/** Gateway-owned recorder joining trusted run, tool, and message lifecycle streams. */
import { randomUUID } from "node:crypto";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { createAgentEventAuditRecorder, } from "./agent-event-audit.js";
import { createAuditEventWriter } from "./audit-event-writer.js";
const log = createSubsystemLogger("audit/events");
let persistenceFailureWarned = false;
export function createAuditEventRecorder(options) {
    let nextAcceptedMessageSequence = 0;
    const writer = options.writer ??
        createAuditEventWriter({
            ...(options.stateDir ? { stateDir: options.stateDir } : {}),
            onContention: (message) => log.warn(message),
            onError: (error) => {
                if (!persistenceFailureWarned) {
                    persistenceFailureWarned = true;
                    log.warn(`audit event persistence failed: ${error}`);
                }
            },
        });
    const agentRecorder = createAgentEventAuditRecorder({
        writer,
        ...(options.terminalSettleMs !== undefined
            ? { terminalSettleMs: options.terminalSettleMs }
            : {}),
    });
    return {
        ...agentRecorder,
        recordExecutionIdentity: writer.recordExecutionIdentity,
        recordExecutionDecision: writer.recordExecutionDecision,
        recordExecutionDecisionWork: writer.recordExecutionDecisionWork,
        recordMessage: (event) => {
            if (options.messageMode === "off") {
                return;
            }
            if (options.messageMode === "direct" && event.conversationKind !== "direct") {
                return;
            }
            nextAcceptedMessageSequence += 1;
            writer.record({
                ...event,
                sourceId: event.sourceId?.trim() || `message:${randomUUID()}`,
                sourceSequence: nextAcceptedMessageSequence,
            });
        },
    };
}
