export function buildLegacyMigrationPreview(plan) {
    if (plan.kind === "plugin-state-import") {
        return plan.preview ?? `- ${plan.label}: ${plan.sourcePath}`;
    }
    return `- ${plan.label}: ${plan.sourcePath} → ${plan.targetPath}`;
}
