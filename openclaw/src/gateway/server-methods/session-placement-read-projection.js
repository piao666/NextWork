import { projectWorkerPlacementMove, projectWorkerSessionPlacement, readWorkerPlacementIdentity, } from "../worker-environments/placement-projector.js";
function projectSessionPlacementFields(params) {
    const placement = params.sessionId ? params.placements?.get(params.sessionId) : undefined;
    const move = params.sessionId ? params.moves?.get(params.sessionId) : undefined;
    return {
        ...(placement
            ? {
                placement: projectWorkerSessionPlacement(placement, params.context.workerPlacementDiskSpaceReader?.read(placement), params.context.workerPlacementRunnerAvailabilityReader?.read(placement), readWorkerPlacementIdentity(placement, params.context.workerEnvironmentService)),
            }
            : {}),
        ...(move ? { placementMove: projectWorkerPlacementMove(move) } : {}),
    };
}
export function createSessionPlacementBatchProjector(context, sessions) {
    const sessionIds = sessions.flatMap((session) => (session.sessionId ? [session.sessionId] : []));
    const placements = context.workerSessionPlacementService?.getMany(sessionIds);
    const moves = context.workerSessionPlacementService?.getPlacementMoves?.(sessionIds);
    return (sessionId) => projectSessionPlacementFields({ context, sessionId, placements, moves });
}
export function readSessionPlacementFields(context, sessionId) {
    return createSessionPlacementBatchProjector(context, sessionId ? [{ sessionId }] : [{}])(sessionId);
}
