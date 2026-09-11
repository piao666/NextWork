import { appendGatewayLifecycleAuditLog, } from "../../daemon/restart-logs.js";
import { createGatewayLifecycleMutationReporter } from "../../daemon/service-mutation.js";
import { isTerminalInteractive } from "../terminal-interactivity.js";
export function appendGatewayLifecycleAudit(params) {
    appendGatewayLifecycleAuditLog(params.env ?? process.env, {
        action: params.action,
        source: params.source,
        mode: params.mode,
        ...(params.pid === undefined ? {} : { pid: params.pid }),
        interactive: isTerminalInteractive(),
    });
}
export function createGatewayLifecycleMutationAudit(params) {
    const reportMutation = createGatewayLifecycleMutationReporter((mutation) => {
        appendGatewayLifecycleAudit({
            action: params.action,
            source: params.source ?? "cli",
            mode: mutation.mode,
            ...(params.env === undefined ? {} : { env: params.env }),
        });
    });
    return (mutation) => reportMutation(mutation.mode);
}
export function createServiceLifecycleMutationAudit(params) {
    return params.serviceNoun === "Gateway"
        ? createGatewayLifecycleMutationAudit({ action: params.action })
        : undefined;
}
export function appendServiceLifecycleRepairAudit(params) {
    if (params.serviceNoun !== "Gateway") {
        return;
    }
    appendGatewayLifecycleAudit({
        action: params.action,
        source: "cli",
        mode: "service-repair",
        ...(params.pid === undefined ? {} : { pid: params.pid }),
    });
}
