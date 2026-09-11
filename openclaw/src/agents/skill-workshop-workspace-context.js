import { AsyncLocalStorage } from "node:async_hooks";
const canonicalSkillWorkspace = new AsyncLocalStorage();
export function runWithCanonicalSkillWorkspace(canonicalWorkspaceDir, run) {
    return canonicalWorkspaceDir ? canonicalSkillWorkspace.run(canonicalWorkspaceDir, run) : run();
}
export function getCanonicalSkillWorkspace() {
    return canonicalSkillWorkspace.getStore();
}
