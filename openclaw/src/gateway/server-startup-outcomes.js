import { hasConfiguredInternalHooks } from "../hooks/configured.js";
import { isTruthyEnvValue } from "../infra/env.js";
const GATEWAY_STARTUP_SUBSYSTEMS = [
    "internal-hooks",
    "internal-startup-hook",
    "gateway-start-hooks",
    "gmail-watcher",
    "gmail-model",
];
function skipped(subsystem, reason) {
    return { subsystem, status: "skipped", reason };
}
function resolveOutcomePlan(params) {
    const internalHooks = params.cfg.hooks?.internal?.enabled === false
        ? "hooks-disabled"
        : hasConfiguredInternalHooks(params.cfg)
            ? "configured"
            : "not-configured";
    const gmailWatcher = !params.cfg.hooks?.enabled
        ? "hooks-disabled"
        : !params.cfg.hooks.gmail?.account
            ? "no-gmail-account"
            : isTruthyEnvValue((params.env ?? process.env).OPENCLAW_SKIP_GMAIL_WATCHER)
                ? "disabled-by-environment"
                : "scheduled";
    return {
        internalHooks,
        gatewayStartHooks: params.gatewayStartHooks,
        gmailWatcher,
        gmailModel: params.cfg.hooks?.gmail?.model ? "scheduled" : "not-configured",
    };
}
/** Create the complete initial outcome set; awaited startup work may replace entries later. */
export function createGatewayStartupOutcomeRecorder(params) {
    const plan = resolveOutcomePlan(params);
    const internalHooks = plan.internalHooks === "configured"
        ? skipped("internal-hooks", "no-handlers-loaded")
        : skipped("internal-hooks", plan.internalHooks);
    const internalStartupHook = plan.internalHooks === "hooks-disabled"
        ? skipped("internal-startup-hook", "hooks-disabled")
        : skipped("internal-startup-hook", "no-handlers-loaded");
    const outcomes = new Map([
        ["internal-hooks", internalHooks],
        ["internal-startup-hook", internalStartupHook],
        [
            "gateway-start-hooks",
            plan.gatewayStartHooks
                ? { subsystem: "gateway-start-hooks", status: "scheduled" }
                : skipped("gateway-start-hooks", "no-handlers-loaded"),
        ],
        [
            "gmail-watcher",
            plan.gmailWatcher === "scheduled"
                ? { subsystem: "gmail-watcher", status: "scheduled" }
                : skipped("gmail-watcher", plan.gmailWatcher),
        ],
        [
            "gmail-model",
            plan.gmailModel === "scheduled"
                ? { subsystem: "gmail-model", status: "scheduled" }
                : skipped("gmail-model", "not-configured"),
        ],
    ]);
    return {
        record: (outcome) => {
            outcomes.set(outcome.subsystem, outcome);
        },
        snapshot: () => GATEWAY_STARTUP_SUBSYSTEMS.flatMap((subsystem) => {
            const outcome = outcomes.get(subsystem);
            return outcome ? [outcome] : [];
        }),
    };
}
/** Format outcomes in canonical order regardless of collection order. */
export function formatGatewayStartupOutcomes(outcomes) {
    const bySubsystem = new Map(outcomes.map((outcome) => [outcome.subsystem, outcome]));
    const entries = GATEWAY_STARTUP_SUBSYSTEMS.flatMap((subsystem) => {
        const outcome = bySubsystem.get(subsystem);
        if (!outcome) {
            return [];
        }
        const detail = "reason" in outcome ? ` (${outcome.reason})` : "";
        return `${outcome.subsystem}=${outcome.status}${detail}`;
    });
    return `gateway startup outcomes: ${entries.join("; ")}`;
}
