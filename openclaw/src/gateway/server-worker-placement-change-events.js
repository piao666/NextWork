import { formatErrorMessage } from "../infra/errors.js";
import { emitSessionsChanged } from "./server-methods/session-change-event.js";
export function createGatewayWorkerPlacementChangePublisher(params) {
    const warnPlacementChangeFailure = (error) => {
        try {
            params.warn(`Worker placement session change reporting failed: ${formatErrorMessage(error)}`);
        }
        catch {
            // Reporting failures must never replace a committed placement outcome.
        }
    };
    const snapshotPlacements = () => new Map(params.placements.list().map((placement) => [
        placement.sessionId,
        {
            state: placement.state,
            generation: placement.generation,
            updatedAtMs: placement.updatedAtMs,
            sessionKey: placement.sessionKey,
            agentId: placement.agentId,
        },
    ]));
    return async (operation) => {
        let context;
        let before;
        try {
            context = params.getSessionChangeContext?.();
            if (context) {
                before = snapshotPlacements();
            }
        }
        catch (error) {
            warnPlacementChangeFailure(error);
        }
        if (!context || !before) {
            return await operation();
        }
        try {
            return await operation();
        }
        finally {
            try {
                const after = snapshotPlacements();
                for (const [sessionId, previous] of before) {
                    const current = after.get(sessionId);
                    if (current &&
                        current.state === previous.state &&
                        current.generation === previous.generation &&
                        current.updatedAtMs === previous.updatedAtMs &&
                        current.sessionKey === previous.sessionKey &&
                        current.agentId === previous.agentId) {
                        after.delete(sessionId);
                        continue;
                    }
                    if (!current) {
                        after.set(sessionId, previous);
                    }
                }
                for (const placement of after.values()) {
                    try {
                        emitSessionsChanged(context, {
                            reason: "placement",
                            sessionKey: placement.sessionKey,
                            agentId: placement.agentId,
                        });
                    }
                    catch (error) {
                        warnPlacementChangeFailure(error);
                    }
                }
            }
            catch (error) {
                warnPlacementChangeFailure(error);
            }
        }
    };
}
