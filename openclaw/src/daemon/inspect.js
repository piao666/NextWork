/** Inspects installed platform services for extra OpenClaw or legacy gateway jobs. */
import fs from "node:fs/promises";
import path from "node:path";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { GATEWAY_SERVICE_KIND, GATEWAY_SERVICE_MARKER, resolveGatewayLaunchAgentLabel, resolveGatewaySystemdServiceName, resolveGatewayWindowsTaskName, } from "./constants.js";
import { resolveLaunchAgentLabel } from "./launchd-label.js";
import { parseLaunchdPlistLabel } from "./launchd-plist.js";
import { readLaunchDaemonPlistLabel } from "./launchd-system.js";
import { resolveDaemonHomeDir } from "./paths.js";
import { execSchtasks } from "./schtasks-exec.js";
import { parseSystemdExecStart } from "./systemd-unit.js";
const EXTRA_MARKERS = ["openclaw", "clawdbot"];
const SYSTEMD_REFERENCE_ONLY_KEYS = new Set([
    "after",
    "before",
    "bindsto",
    "conflicts",
    "partof",
    "propagatesreloadto",
    "reloadpropagatedfrom",
    "requisite",
    "requires",
    "upholds",
    "wants",
]);
function quotePosixCleanupArgument(value) {
    return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
export function renderGatewayServiceCleanupHints(services = []) {
    const hints = [];
    for (const service of services) {
        switch (service.platform) {
            case "darwin": {
                const plistPath = service.detail.startsWith("plist:")
                    ? service.detail.slice("plist:".length).trim()
                    : undefined;
                // Global LaunchAgents still run in a GUI domain; only LaunchDaemons
                // belong to the system domain regardless of their shared file scope.
                const domain = service.scope === "system" && plistPath?.startsWith("/Library/LaunchDaemons/")
                    ? "system"
                    : "gui/$UID";
                const launchctlCommand = domain === "system" ? "sudo launchctl" : "launchctl";
                hints.push(`${launchctlCommand} bootout ${domain}/${quotePosixCleanupArgument(service.label)}`);
                if (plistPath) {
                    const removeCommand = service.scope === "system" ? "sudo rm" : "rm";
                    hints.push(`${removeCommand} ${quotePosixCleanupArgument(plistPath)}`);
                }
                break;
            }
            case "linux": {
                const systemctlCommand = service.scope === "user" ? "systemctl --user" : "sudo systemctl";
                hints.push(`${systemctlCommand} disable --now -- ${quotePosixCleanupArgument(service.label)}`);
                if (service.detail.startsWith("unit:")) {
                    const unitPath = service.detail.slice("unit:".length).trim();
                    if (unitPath) {
                        const removeCommand = service.scope === "system" ? "sudo rm" : "rm";
                        hints.push(`${removeCommand} ${quotePosixCleanupArgument(unitPath)}`);
                    }
                }
                break;
            }
            case "win32":
                // The hint can be pasted into cmd.exe or PowerShell, so exclude names
                // that either shell can expand rather than guessing a common escape.
                if (/^[A-Za-z0-9_. ()\\/-]+$/.test(service.label)) {
                    hints.push(`schtasks /Delete /TN "${service.label}" /F`);
                }
                break;
        }
    }
    return hints;
}
function hasGatewaySubcommandArg(args) {
    return args.some((arg) => {
        const normalized = normalizeLowercaseStringOrEmpty(arg);
        return normalized === "gateway" || /(^|\s)gateway(\s|$)/.test(normalized);
    });
}
export function detectMarkerLineWithGateway(contents) {
    // Join line continuations before scanning systemd ExecStart commands; marker
    // detection must ignore relationship-only unit keys.
    const lower = normalizeLowercaseStringOrEmpty(contents.replace(/\\\r?\n\s*/g, " "));
    for (const line of lower.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) {
            continue;
        }
        const assignment = trimmed.indexOf("=");
        if (assignment > 0) {
            const key = trimmed.slice(0, assignment).trim();
            if (SYSTEMD_REFERENCE_ONLY_KEYS.has(key)) {
                continue;
            }
            if (key === "execstart" &&
                !hasGatewaySubcommandArg(parseSystemdExecStart(trimmed.slice(assignment + 1).trim()))) {
                continue;
            }
            if (key !== "execstart") {
                continue;
            }
        }
        if (!trimmed.includes("gateway")) {
            continue;
        }
        for (const marker of EXTRA_MARKERS) {
            if (trimmed.includes(marker)) {
                return marker;
            }
        }
    }
    return null;
}
function hasGatewayServiceMarker(content) {
    const lower = normalizeLowercaseStringOrEmpty(content);
    const markerKeys = ["openclaw_service_marker"];
    const kindKeys = ["openclaw_service_kind"];
    const markerValues = [normalizeLowercaseStringOrEmpty(GATEWAY_SERVICE_MARKER)];
    const hasMarkerKey = markerKeys.some((key) => lower.includes(key));
    const hasKindKey = kindKeys.some((key) => lower.includes(key));
    const hasMarkerValue = markerValues.some((value) => lower.includes(value));
    return (hasMarkerKey &&
        hasKindKey &&
        hasMarkerValue &&
        lower.includes(normalizeLowercaseStringOrEmpty(GATEWAY_SERVICE_KIND)));
}
function extractPlistKeyBlock(contents, key, tag) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`<key>${escapedKey}<\\/key>\\s*<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
    const match = contents.match(pattern);
    return match?.[1]?.trim() || null;
}
function extractPlistStringValues(contents, key, tag) {
    const block = extractPlistKeyBlock(contents, key, tag);
    if (!block) {
        return [];
    }
    if (tag === "string") {
        return [block];
    }
    return Array.from(block.matchAll(/<string>([\s\S]*?)<\/string>/gi))
        .map((match) => match[1]?.trim() ?? "")
        .filter(Boolean);
}
function detectLaunchdGatewayExecutionMarker(contents) {
    const program = extractPlistStringValues(contents, "Program", "string");
    const programArguments = extractPlistStringValues(contents, "ProgramArguments", "array");
    if (!hasGatewaySubcommandArg(programArguments)) {
        return null;
    }
    // Only execution command fields identify gateway jobs; labels alone catch too
    // many unrelated helper jobs.
    const launchCommand = normalizeLowercaseStringOrEmpty([...program, ...programArguments].filter(Boolean).join("\n"));
    for (const marker of EXTRA_MARKERS) {
        if (launchCommand.includes(marker)) {
            return marker;
        }
    }
    return null;
}
function isOpenClawGatewayLaunchdService(label, contents) {
    if (hasGatewayServiceMarker(contents)) {
        return true;
    }
    if (detectLaunchdGatewayExecutionMarker(contents) !== "openclaw") {
        return false;
    }
    return label.startsWith("ai.openclaw.");
}
function isOpenClawGatewaySystemdService(name, contents) {
    if (hasGatewayServiceMarker(contents)) {
        return true;
    }
    if (!name.startsWith("openclaw-gateway")) {
        return false;
    }
    return normalizeLowercaseStringOrEmpty(contents).includes("gateway");
}
function isOpenClawGatewayTaskName(name) {
    const normalized = normalizeLowercaseStringOrEmpty(name);
    if (!normalized) {
        return false;
    }
    // Windows schtasks /Query returns task names prefixed with \ (e.g.
    // \OpenClaw Gateway for root-folder tasks). Strip the leading
    // backslash so the configured name matches correctly and the live
    // gateway task is not misidentified as an extra gateway service.
    const stripped = normalized.replace(/^\\+/, "");
    const defaultName = normalizeLowercaseStringOrEmpty(resolveGatewayWindowsTaskName());
    return stripped === defaultName || /^openclaw gateway \(.+\)$/.test(stripped);
}
function isIgnoredLaunchdLabel(label) {
    return label === resolveGatewayLaunchAgentLabel();
}
function isIgnoredSystemdName(name) {
    return name === resolveGatewaySystemdServiceName();
}
function isLegacyLabel(label) {
    const lower = normalizeLowercaseStringOrEmpty(label);
    return lower.includes("clawdbot");
}
async function readDirEntries(dir) {
    try {
        return await fs.readdir(dir);
    }
    catch {
        return [];
    }
}
async function readUtf8File(filePath) {
    try {
        return await fs.readFile(filePath, "utf8");
    }
    catch {
        return null;
    }
}
async function collectServiceFiles(params) {
    const out = [];
    const entries = await readDirEntries(params.dir);
    for (const entry of entries) {
        if (!entry.endsWith(params.extension)) {
            continue;
        }
        const name = entry.slice(0, -params.extension.length);
        if (params.isIgnoredName(name)) {
            continue;
        }
        const fullPath = path.join(params.dir, entry);
        const contents = await readUtf8File(fullPath);
        if (contents === null) {
            continue;
        }
        out.push({ entry, name, fullPath, contents });
    }
    return out;
}
async function scanLaunchdDir(params) {
    const results = [];
    const candidates = await collectServiceFiles({
        dir: params.dir,
        extension: ".plist",
        isIgnoredName: params.includeManagedOpenClaw ? () => false : isIgnoredLaunchdLabel,
    });
    for (const { name: labelFromName, fullPath, contents } of candidates) {
        const nativeLabel = params.includeManagedOpenClaw
            ? await readLaunchDaemonPlistLabel(fullPath)
            : null;
        const label = nativeLabel?.status === "ok"
            ? nativeLabel.label
            : (parseLaunchdPlistLabel(contents) ?? labelFromName);
        const legacyLabel = isLegacyLabel(labelFromName) || isLegacyLabel(label);
        const executionMarker = detectLaunchdGatewayExecutionMarker(contents);
        const marker = label === params.managedLabel ||
            hasGatewayServiceMarker(contents) ||
            executionMarker === "openclaw"
            ? "openclaw"
            : executionMarker === "clawdbot" || legacyLabel
                ? "clawdbot"
                : null;
        if (!marker) {
            continue;
        }
        // Managed current services are expected; this scan reports extra jobs that
        // can compete for ports or survive old installs.
        if (!params.includeManagedOpenClaw && isIgnoredLaunchdLabel(label)) {
            continue;
        }
        if (!params.includeManagedOpenClaw &&
            marker === "openclaw" &&
            isOpenClawGatewayLaunchdService(label, contents)) {
            continue;
        }
        results.push({
            platform: "darwin",
            label,
            detail: `plist: ${fullPath}`,
            scope: params.scope,
            marker,
            legacy: marker !== "openclaw" || isLegacyLabel(label),
        });
    }
    return results;
}
async function scanSystemdDir(params) {
    const results = [];
    const candidates = await collectServiceFiles({
        dir: params.dir,
        extension: ".service",
        isIgnoredName: params.includeManagedOpenClaw ? () => false : isIgnoredSystemdName,
    });
    for (const { entry, name, fullPath, contents } of candidates) {
        const marker = hasGatewayServiceMarker(contents)
            ? "openclaw"
            : detectMarkerLineWithGateway(contents);
        if (!marker) {
            continue;
        }
        if (!params.includeManagedOpenClaw &&
            marker === "openclaw" &&
            isOpenClawGatewaySystemdService(name, contents)) {
            continue;
        }
        results.push({
            platform: "linux",
            label: entry,
            detail: `unit: ${fullPath}`,
            scope: params.scope,
            marker,
            legacy: marker !== "openclaw",
        });
    }
    return results;
}
export async function findSystemGatewayServices() {
    if (process.platform !== "linux") {
        return [];
    }
    const results = [];
    try {
        for (const dir of ["/etc/systemd/system", "/usr/lib/systemd/system", "/lib/systemd/system"]) {
            results.push(...(await scanSystemdDir({
                dir,
                scope: "system",
                includeManagedOpenClaw: true,
            })));
        }
    }
    catch {
        return [];
    }
    return results;
}
function parseSchtasksList(output) {
    const tasks = [];
    let current = null;
    for (const rawLine of output.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) {
            if (current) {
                tasks.push(current);
                current = null;
            }
            continue;
        }
        const idx = line.indexOf(":");
        if (idx <= 0) {
            continue;
        }
        const key = normalizeLowercaseStringOrEmpty(line.slice(0, idx));
        const value = line.slice(idx + 1).trim();
        if (!value) {
            continue;
        }
        if (key === "taskname") {
            if (current) {
                tasks.push(current);
            }
            current = { name: value };
            continue;
        }
        if (!current) {
            continue;
        }
        if (key === "task to run") {
            current.taskToRun = value;
        }
    }
    if (current) {
        tasks.push(current);
    }
    return tasks;
}
export async function findExtraGatewayServices(env, opts = {}) {
    const results = [];
    const seen = new Set();
    const push = (svc) => {
        const key = `${svc.platform}:${svc.label}:${svc.detail}:${svc.scope}`;
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        results.push(svc);
    };
    if (process.platform === "darwin") {
        try {
            const home = resolveDaemonHomeDir(env);
            const userDir = path.join(home, "Library", "LaunchAgents");
            for (const svc of await scanLaunchdDir({
                dir: userDir,
                scope: "user",
            })) {
                push(svc);
            }
            if (opts.deep) {
                for (const svc of await scanLaunchdDir({
                    dir: path.join(path.sep, "Library", "LaunchAgents"),
                    scope: "system",
                })) {
                    push(svc);
                }
                for (const svc of await scanLaunchdDir({
                    dir: path.join(path.sep, "Library", "LaunchDaemons"),
                    scope: "system",
                    includeManagedOpenClaw: true,
                    managedLabel: resolveLaunchAgentLabel(env),
                })) {
                    push(svc);
                }
            }
        }
        catch {
            return results;
        }
        return results;
    }
    if (process.platform === "linux") {
        try {
            const home = resolveDaemonHomeDir(env);
            const userDir = path.join(home, ".config", "systemd", "user");
            for (const svc of await scanSystemdDir({
                dir: userDir,
                scope: "user",
            })) {
                push(svc);
            }
            if (opts.deep) {
                for (const dir of [
                    "/etc/systemd/system",
                    "/usr/lib/systemd/system",
                    "/lib/systemd/system",
                ]) {
                    for (const svc of await scanSystemdDir({
                        dir,
                        scope: "system",
                    })) {
                        push(svc);
                    }
                }
            }
        }
        catch {
            return results;
        }
        return results;
    }
    if (process.platform === "win32") {
        if (!opts.deep) {
            return results;
        }
        const res = await execSchtasks(["/Query", "/FO", "LIST", "/V"]);
        if (res.code !== 0) {
            return results;
        }
        const tasks = parseSchtasksList(res.stdout);
        for (const task of tasks) {
            const name = task.name.trim();
            if (!name) {
                continue;
            }
            if (isOpenClawGatewayTaskName(name)) {
                continue;
            }
            const lowerName = normalizeLowercaseStringOrEmpty(name);
            const lowerCommand = normalizeLowercaseStringOrEmpty(task.taskToRun ?? "");
            let marker = null;
            for (const candidate of EXTRA_MARKERS) {
                if (lowerName.includes(candidate) || lowerCommand.includes(candidate)) {
                    marker = candidate;
                    break;
                }
            }
            if (!marker) {
                continue;
            }
            push({
                platform: "win32",
                label: name,
                detail: task.taskToRun ? `task: ${name}, run: ${task.taskToRun}` : name,
                scope: "system",
                marker,
                legacy: marker !== "openclaw",
            });
        }
        return results;
    }
    return results;
}
