/** Process env key that marks child commands as launched by the OpenClaw CLI. */
export const OPENCLAW_CLI_ENV_VAR = "OPENCLAW_CLI";
/** Stable marker value used for OpenClaw-launched subprocess detection. */
const OPENCLAW_CLI_ENV_VALUE = "1";
/** Returns a cloned env object with the OpenClaw CLI marker set. */
export function markOpenClawExecEnv(
/** Source environment to clone before adding the subprocess marker. */
env) {
    return {
        ...env,
        [OPENCLAW_CLI_ENV_VAR]: OPENCLAW_CLI_ENV_VALUE,
    };
}
/** Mutates an existing process env object so current-process children inherit the marker. */
export function ensureOpenClawExecMarkerOnProcess(
/** Process env object to mutate; defaults to the current process environment. */
env = process.env) {
    env[OPENCLAW_CLI_ENV_VAR] = OPENCLAW_CLI_ENV_VALUE;
    return env;
}
