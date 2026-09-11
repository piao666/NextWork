let currentReloadGeneration = 0;
let abortGeneration;
export function nextGatewayReloadGeneration() {
    return ++currentReloadGeneration;
}
export function isCurrentGatewayReloadGeneration(generation) {
    return generation === currentReloadGeneration;
}
export function isGatewayReloadGenerationAborted(generation) {
    return abortGeneration !== undefined && generation <= abortGeneration;
}
/** Signal any in-progress deferred channel reload to abort immediately. */
export function abortPendingChannelReloads() {
    abortGeneration = currentReloadGeneration;
}
export class GatewayHotReloadCancelledError extends Error {
    constructor() {
        super("config hot reload cancelled by config supersession or in-process restart");
        this.name = "GatewayHotReloadCancelledError";
    }
}
export class GatewayHotReloadRecoveryError extends Error {
    constructor(surface) {
        super(`config hot reload committed but could not schedule recovery for ${surface}`);
        this.name = "GatewayHotReloadRecoveryError";
    }
}
export class GatewayReloadRequiresRecoveryOwnerError extends Error {
    constructor(surface) {
        super(`config reload requires a managed gateway restart owner for ${surface}`);
        this.name = "GatewayReloadRequiresRecoveryOwnerError";
    }
}
export class GatewayHotReloadStaleSecretsError extends Error {
    constructor() {
        super("runtime secrets changed while config hot reload was deferred");
        this.name = "GatewayHotReloadStaleSecretsError";
    }
}
export class GatewayConfigReloadSupersededError extends Error {
    constructor() {
        super("config reload superseded by a newer runtime config source");
        this.name = "GatewayConfigReloadSupersededError";
    }
}
export function createReloadCancellationError(superseded) {
    return superseded
        ? new GatewayConfigReloadSupersededError()
        : new GatewayHotReloadCancelledError();
}
export function assertReloadPublicationCurrent(publicationCurrent, restartStopped) {
    if (!publicationCurrent || restartStopped) {
        throw createReloadCancellationError(!publicationCurrent);
    }
}
