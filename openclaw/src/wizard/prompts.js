/**
 * Device-code phishing gets the victim to enter the attacker's code, so warning
 * only against sharing the code misses the actual attack. Wording tracks the
 * Codex CLI prompt so operators see one story across both tools.
 */
export const DEVICE_CODE_PHISHING_WARNING = "Continue only if you started this sign-in yourself. If a website or another person gave you this code, cancel.";
export class WizardCancelledError extends Error {
    constructor(message = "wizard cancelled") {
        super(message);
        this.name = "WizardCancelledError";
    }
}
export class WizardNavigationError extends Error {
    direction;
    constructor(direction) {
        super(`wizard navigate ${direction}`);
        this.direction = direction;
        this.name = "WizardNavigationError";
    }
}
