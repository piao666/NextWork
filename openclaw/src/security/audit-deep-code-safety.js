import { createLazyRuntimeModule } from "../shared/lazy-runtime.js";
/** Lazily load deep audit code paths so normal audits avoid plugin/skill scans. */
const loadAuditDeepModule = createLazyRuntimeModule(() => import("./audit.deep.runtime.js"));
/** Collect plugin and installed-skill code safety findings when deep audit is enabled. */
export async function collectDeepCodeSafetyFindings(params) {
    if (!params.deep) {
        return [];
    }
    const auditDeep = await loadAuditDeepModule();
    return [
        ...(await auditDeep.collectPluginsCodeSafetyFindings({
            stateDir: params.stateDir,
            summaryCache: params.summaryCache,
        })),
        ...(await auditDeep.collectInstalledSkillsCodeSafetyFindings({
            cfg: params.cfg,
            stateDir: params.stateDir,
            workspaceDir: params.workspaceDir,
            summaryCache: params.summaryCache,
        })),
    ];
}
