/** Lazily loads install scanning so normal plugin startup avoids policy/runtime imports. */
async function loadInstallSecurityScanRuntime() {
    return await import("./install-security-scan.runtime.js");
}
/** Scans an unpacked bundle source before plugin install/update. */
export async function scanBundleInstallSource(params) {
    const { scanBundleInstallSourceRuntime } = await loadInstallSecurityScanRuntime();
    return await scanBundleInstallSourceRuntime(params);
}
/** Scans a package source directory and executable metadata before install/update. */
export async function scanPackageInstallSource(params) {
    const { scanPackageInstallSourceRuntime } = await loadInstallSecurityScanRuntime();
    return await scanPackageInstallSourceRuntime(params);
}
/** Scans the installed package dependency tree after npm resolution. */
export async function scanInstalledPackageDependencyTree(params) {
    const { scanInstalledPackageDependencyTreeRuntime } = await loadInstallSecurityScanRuntime();
    return await scanInstalledPackageDependencyTreeRuntime(params);
}
/**
 * Retained for install.runtime compatibility with pre-v2026.6.5 lazy install chunks.
 * Remove only with the matching runtime-postbuild legacy alias cleanup.
 */
export async function scanFileInstallSource(params) {
    const { scanFileInstallSourceRuntime } = await loadInstallSecurityScanRuntime();
    return await scanFileInstallSourceRuntime(params);
}
/** Runs npm install policy checks before package install side effects. */
export async function preflightPluginNpmInstallPolicy(params) {
    const { preflightPluginNpmInstallPolicyRuntime } = await loadInstallSecurityScanRuntime();
    return await preflightPluginNpmInstallPolicyRuntime(params);
}
/** Runs git install policy checks before plugin install side effects. */
export async function preflightPluginGitInstallPolicy(params) {
    const { preflightPluginGitInstallPolicyRuntime } = await loadInstallSecurityScanRuntime();
    return await preflightPluginGitInstallPolicyRuntime(params);
}
/** Evaluates shared install policy for skill-managed dependency installs. */
export async function evaluateSkillInstallPolicy(params) {
    const { evaluateSkillInstallPolicyRuntime } = await loadInstallSecurityScanRuntime();
    return await evaluateSkillInstallPolicyRuntime(params);
}
