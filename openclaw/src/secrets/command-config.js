/** Collects and analyzes command-scoped secret assignments from OpenClaw config. */
import { getAuthoredConfigSecretRef, resolveConfigSecretRef } from "../config/resolution-facts.js";
import { resolveSecretInputRef } from "../config/types.secrets.js";
import { getPath } from "./path-utils.js";
import { isExpectedResolvedSecretValue } from "./secret-value.js";
import { discoverConfigSecretTargetsByIds } from "./target-registry.js";
/**
 * Compares source SecretRefs with the active resolved snapshot for command-time assignments.
 */
/** Analyzes command secret assignments without mutating the source config. */
export function analyzeCommandSecretAssignmentsFromSnapshot(params) {
    const defaults = params.sourceConfig.secrets?.defaults;
    const assignments = [];
    const diagnostics = [];
    const unresolved = [];
    const inactive = [];
    for (const target of discoverConfigSecretTargetsByIds(params.sourceConfig, params.targetIds)) {
        if (params.allowedPaths && !params.allowedPaths.has(target.path)) {
            continue;
        }
        const inlineCandidateRef = resolveConfigSecretRef({
            config: params.sourceConfig,
            path: target.path,
            value: target.value,
            defaults,
        });
        const { explicitRef, ref } = resolveSecretInputRef({
            value: inlineCandidateRef,
            refValue: target.refValue,
            defaults,
        });
        if (!ref) {
            continue;
        }
        const resolved = getPath(params.resolvedConfig, target.pathSegments);
        if (getAuthoredConfigSecretRef(params.resolvedConfig, target.path) ||
            !isExpectedResolvedSecretValue(resolved, target.entry.expectedResolvedValue)) {
            // Inactive surfaces are diagnostics, not hard failures; active unresolved refs block the
            // command because the runtime snapshot promised that target was usable.
            if (params.inactiveRefPaths?.has(target.path)) {
                diagnostics.push(`${target.path}: secret ref is configured on an inactive surface; skipping command-time assignment.`);
                inactive.push({
                    path: target.path,
                    pathSegments: [...target.pathSegments],
                });
                continue;
            }
            unresolved.push({
                path: target.path,
                pathSegments: [...target.pathSegments],
            });
            continue;
        }
        assignments.push({
            path: target.path,
            pathSegments: [...target.pathSegments],
            value: resolved,
        });
        const hasCompetingSiblingRef = target.entry.secretShape === "sibling_ref" && explicitRef && inlineCandidateRef; // pragma: allowlist secret
        if (hasCompetingSiblingRef) {
            // Sibling refs are the canonical target for these surfaces; inline refs are legacy overlap.
            diagnostics.push(`${target.path}: both inline and sibling ref were present; sibling ref took precedence.`);
        }
    }
    return { assignments, diagnostics, unresolved, inactive };
}
