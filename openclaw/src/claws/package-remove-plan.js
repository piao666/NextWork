import { clawPackageRemovalSelector, } from "./package-remove.js";
export function projectClawPackageRemovePlan(params) {
    const selected = new Set(params.cleanup?.selected ?? []);
    const blockers = [];
    const actions = params.decisions.map((decision) => {
        const pkg = decision.packageRef;
        const selector = clawPackageRemovalSelector(pkg);
        selected.delete(selector);
        if (decision.blocked) {
            blockers.push({
                code: "referenced_cleanup_requires_override",
                message: `${selector}: ${decision.reason ?? "explicit conflict override is required"}`,
            });
        }
        const inspected = params.inspections.find((candidate) => candidate.kind === pkg.kind &&
            candidate.source === pkg.source &&
            candidate.ref === pkg.ref &&
            candidate.version === pkg.version);
        return {
            kind: "packageRef",
            id: selector,
            action: decision.action === "uninstall" ? "uninstall" : "release",
            target: `${pkg.source}:${pkg.ref}@${pkg.version}`,
            blocked: Boolean(decision.blocked),
            details: {
                expectedState: inspected?.state ?? "incomplete",
                status: pkg.status,
                relationship: pkg.relationship,
                origin: pkg.origin,
                introducedByClawAdd: pkg.origin === "claw-introduced",
                independentOwner: pkg.independentOwner,
                affectedClawAgentIds: decision.affectedClawAgentIds,
                cleanupMode: params.cleanup?.mode ?? "retain",
                availableCleanupModes: pkg.relationship === "referenced"
                    ? ["retain", "remove-if-unused", "remove-selected"]
                    : ["remove"],
            },
            ...(decision.reason ? { reason: decision.reason } : {}),
        };
    });
    for (const selector of selected) {
        blockers.push({
            code: "referenced_cleanup_not_found",
            message: `Selected referenced resource ${JSON.stringify(selector)} is not owned by this Claw.`,
        });
    }
    return { actions, blockers };
}
