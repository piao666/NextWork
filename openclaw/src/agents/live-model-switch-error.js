/** Control-flow error used to request a live session model switch. */
export class LiveSessionModelSwitchError extends Error {
    provider;
    model;
    agentRuntimeOverride;
    authProfileId;
    authProfileIdSource;
    constructor(selection) {
        super(`Live session model switch requested: ${selection.provider}/${selection.model}`);
        this.name = "LiveSessionModelSwitchError";
        this.provider = selection.provider;
        this.model = selection.model;
        this.agentRuntimeOverride = selection.agentRuntimeOverride;
        this.authProfileId = selection.authProfileId;
        this.authProfileIdSource = selection.authProfileIdSource;
    }
}
