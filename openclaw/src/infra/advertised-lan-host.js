// Resolves the LAN host OpenClaw should advertise to nearby devices.
import { isRfc1918Ipv4Address } from "@openclaw/net-policy/ip";
import { normalizeLowercaseStringOrEmpty as normalizeInterfaceName } from "@openclaw/normalization-core/string-coerce";
import { runCommandWithTimeout as defaultRunCommandWithTimeout } from "../process/exec.js";
import { listExternalInterfaceAddresses, safeNetworkInterfaces, } from "./network-interfaces.js";
const DEFAULT_ROUTE_HINT_TIMEOUT_MS = 3000;
const DEFAULT_ROUTE_HINT_OUTPUT_BYTES = 16 * 1024;
const WINDOWS_DEFAULT_ROUTE_COMMAND = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | " +
    "Select-Object -Property InterfaceAlias,RouteMetric,InterfaceMetric | ConvertTo-Json -Compress";
function normalizeMetric(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === "string" && value.trim()) {
        const parsed = Number.parseInt(value, 10);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
}
function listAdvertisedLanHostCandidates(snapshot) {
    return listExternalInterfaceAddresses(snapshot, "IPv4")
        .filter((entry) => isRfc1918Ipv4Address(entry.address))
        .map((entry, order) => ({
        interfaceName: entry.name,
        address: entry.address,
        order,
    }));
}
function selectAdvertisedLanHost(candidates, routeHints = []) {
    if (candidates.length === 0) {
        return null;
    }
    for (const hint of routeHints) {
        const hintedName = normalizeInterfaceName(hint.interfaceName);
        if (!hintedName) {
            continue;
        }
        const routed = candidates.find((candidate) => normalizeInterfaceName(candidate.interfaceName) === hintedName);
        if (routed) {
            return routed.address;
        }
    }
    return candidates[0]?.address ?? null;
}
function parseWindowsDefaultRouteHints(stdout) {
    const trimmed = stdout.trim();
    if (!trimmed) {
        return [];
    }
    let parsed;
    try {
        parsed = JSON.parse(trimmed);
    }
    catch {
        return [];
    }
    const rankedRows = [];
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    for (const [order, row] of rows.entries()) {
        if (!row || typeof row !== "object") {
            continue;
        }
        const route = row;
        const interfaceName = normalizeInterfaceName(route.InterfaceAlias);
        if (interfaceName) {
            const routeMetric = normalizeMetric(route.RouteMetric);
            const interfaceMetric = normalizeMetric(route.InterfaceMetric);
            rankedRows.push({
                interfaceName,
                effectiveMetric: routeMetric + interfaceMetric,
                routeMetric,
                interfaceMetric,
                order,
            });
        }
    }
    rankedRows.sort((a, b) => a.effectiveMetric - b.effectiveMetric ||
        a.routeMetric - b.routeMetric ||
        a.interfaceMetric - b.interfaceMetric ||
        a.order - b.order);
    return rankedRows.map((row) => ({ interfaceName: row.interfaceName }));
}
function parseMacOsDefaultRouteHints(stdout) {
    const match = /^\s*interface:\s*(\S+)/m.exec(stdout);
    return match?.[1] ? [{ interfaceName: match[1] }] : [];
}
function parseLinuxDefaultRouteHints(stdout) {
    const hints = [];
    for (const line of stdout.split(/\r?\n/)) {
        if (!line.startsWith("default ")) {
            continue;
        }
        const match = /\bdev\s+(\S+)/.exec(line);
        if (match?.[1]) {
            hints.push({ interfaceName: match[1] });
        }
    }
    return hints;
}
async function runRouteHintCommand(runCommandWithTimeout, argv, timeoutMs) {
    try {
        const result = await runCommandWithTimeout(argv, {
            timeoutMs,
            maxOutputBytes: DEFAULT_ROUTE_HINT_OUTPUT_BYTES,
        });
        return result.code === 0 ? result.stdout : null;
    }
    catch {
        return null;
    }
}
async function resolveDefaultRouteHints(params) {
    let argv;
    let parse;
    if (params.platform === "win32") {
        argv = [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            WINDOWS_DEFAULT_ROUTE_COMMAND,
        ];
        parse = parseWindowsDefaultRouteHints;
    }
    else if (params.platform === "darwin") {
        argv = ["route", "-n", "get", "default"];
        parse = parseMacOsDefaultRouteHints;
    }
    else if (params.platform === "linux") {
        argv = ["ip", "-4", "route", "show", "default"];
        parse = parseLinuxDefaultRouteHints;
    }
    else {
        return [];
    }
    const stdout = await runRouteHintCommand(params.runCommandWithTimeout, argv, params.timeoutMs);
    return stdout ? parse(stdout) : [];
}
export async function resolveAdvertisedLanHostCore(options = {}) {
    const candidates = listAdvertisedLanHostCandidates(safeNetworkInterfaces(options.networkInterfaces));
    if (candidates.length === 0) {
        return null;
    }
    const routeHints = await resolveDefaultRouteHints({
        platform: options.platform ?? process.platform,
        runCommandWithTimeout: options.runCommandWithTimeout ?? defaultRunCommandWithTimeout,
        timeoutMs: options.timeoutMs ?? DEFAULT_ROUTE_HINT_TIMEOUT_MS,
    });
    return selectAdvertisedLanHost(candidates, routeHints);
}
