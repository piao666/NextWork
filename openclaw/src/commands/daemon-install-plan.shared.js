// Shared daemon install runtime/path helpers for service plan generation.
import fs from "node:fs";
import path from "node:path";
import { resolvePreferredBunPath, resolvePreferredNodePath } from "../daemon/runtime-paths.js";
import { emitNodeRuntimeWarning, } from "./daemon-install-runtime-warning.js";
/** Detect source-checkout dev mode from the current CLI entrypoint. */
function resolveGatewayDevMode(argv = process.argv) {
    const entry = argv[1];
    const normalizedEntry = entry?.replaceAll("\\", "/");
    return (normalizedEntry !== undefined &&
        normalizedEntry.includes("/src/") &&
        normalizedEntry.endsWith(".ts"));
}
/** Resolve dev-mode and executable inputs for daemon service install planning. */
export async function resolveDaemonInstallRuntimeInputs(params) {
    const devMode = params.devMode ?? resolveGatewayDevMode();
    if (params.wrapperPath?.trim()) {
        return { devMode, runtimePath: params.runtimePath };
    }
    const runtimePath = params.runtimePath ??
        (params.runtime === "bun"
            ? await resolvePreferredBunPath({ env: params.env, runtime: params.runtime })
            : await resolvePreferredNodePath({ env: params.env, runtime: params.runtime }));
    return { devMode, runtimePath };
}
/** Emit runtime warnings for daemon install command arguments. */
export async function emitDaemonInstallRuntimeWarning(params) {
    await emitNodeRuntimeWarning({
        env: params.env,
        runtime: params.runtime,
        nodeProgram: params.programArguments[0],
        warn: params.warn,
        title: params.title,
    });
}
/** Return the runtime binary directory that should be added to daemon PATH. */
export function resolveDaemonRuntimeBinDir(runtimePath) {
    const trimmed = runtimePath?.trim();
    if (!trimmed || !path.isAbsolute(trimmed)) {
        return undefined;
    }
    return [path.dirname(trimmed)];
}
function isOpenClawCommandBasename(basename, platform) {
    if (basename === "openclaw") {
        return true;
    }
    if (platform === "win32") {
        return (basename === "openclaw.cmd" || basename === "openclaw.ps1" || basename === "openclaw.exe");
    }
    return false;
}
function safeRealpathSync(inputPath, realpathSync) {
    if (!inputPath) {
        return undefined;
    }
    try {
        return realpathSync(inputPath);
    }
    catch {
        return undefined;
    }
}
function addUniquePathDir(dirs, dir) {
    if (!dir || !path.isAbsolute(dir) || dirs.includes(dir)) {
        return;
    }
    dirs.push(dir);
}
/** Resolve the OpenClaw CLI binary directory from argv/PATH for daemon PATH. */
function resolveDaemonOpenClawBinDir(params = {}) {
    const platform = params.platform ?? process.platform;
    const argv = params.argv ?? process.argv;
    const env = params.env ?? process.env;
    const existsSync = params.existsSync ?? fs.existsSync;
    const realpathSync = params.realpathSync ?? fs.realpathSync.native;
    const argv1 = argv[1]?.trim();
    const dirs = [];
    if (argv1 &&
        path.isAbsolute(argv1) &&
        isOpenClawCommandBasename(path.basename(argv1), platform)) {
        addUniquePathDir(dirs, path.dirname(argv1));
    }
    const argvRealpath = path.isAbsolute(argv1 ?? "")
        ? safeRealpathSync(argv1, realpathSync)
        : undefined;
    for (const rawSegment of (env.PATH ?? "").split(path.delimiter)) {
        const segment = rawSegment.trim();
        if (!path.isAbsolute(segment)) {
            continue;
        }
        const candidate = path.join(segment, platform === "win32" ? "openclaw.cmd" : "openclaw");
        if (!existsSync(candidate)) {
            continue;
        }
        const candidateRealpath = safeRealpathSync(candidate, realpathSync);
        if (argvRealpath && candidateRealpath && candidateRealpath !== argvRealpath) {
            continue;
        }
        addUniquePathDir(dirs, segment);
    }
    return dirs.length > 0 ? dirs : undefined;
}
/** Merge runtime and OpenClaw binary directories for the daemon service PATH. */
export function resolveDaemonServicePathDirs(params) {
    const dirs = [];
    for (const dir of resolveDaemonRuntimeBinDir(params.runtimePath) ?? []) {
        addUniquePathDir(dirs, dir);
    }
    for (const dir of resolveDaemonOpenClawBinDir(params) ?? []) {
        addUniquePathDir(dirs, dir);
    }
    return dirs.length > 0 ? dirs : undefined;
}
