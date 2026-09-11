/** Typed terminal fact for a selected profile that fails before CLI spawn. */
import { FailoverError } from "../failover-error.js";
export class CliAuthProfilePreparationError extends FailoverError {
    agentDir;
    constructor(params) {
        super(params.message, {
            reason: "auth",
            provider: params.provider,
            profileId: params.profileId,
            cause: params.cause,
        });
        this.name = "CliAuthProfilePreparationError";
        this.agentDir = params.agentDir;
    }
}
