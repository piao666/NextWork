// Integrates with the local Tailscale CLI for tailnet setup and sharing.
import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { asDateTimestampMs, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
import { asNullableObjectRecord as readRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { runExec } from "../process/exec.js";
import { signalProcessTree } from "../process/kill-tree.js";
import { isVitestRuntimeEnv } from "./env.js";
import { toErrorObject } from "./errors.js";
import { retryAsync } from "./retry.js";
import { TAILSCALE_ROUTE_OWNER_ARG, } from "./tailscale-route-owner-protocol.js";
import { TailscaleRouteOwnershipConflictError } from "./tailscale-route-ownership-error.js";
const TAILSCALE_STATUS_ATTEMPTS = 3;
const TAILSCALE_STATUS_RETRY_DELAY_MS = 500;
const TAILSCALE_ROUTE_START_TIMEOUT_MS = 15000;
const TAILSCALE_ROUTE_STOP_TIMEOUT_MS = 4000;
function parsePossiblyNoisyJsonObject(stdout) {
    const trimmed = stdout.trim();
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
        return JSON.parse(trimmed.slice(start, end + 1));
    }
    return JSON.parse(trimmed);
}
function tailnetHostnameFromStatus(parsed) {
    const self = typeof parsed.Self === "object" && parsed.Self !== null
        ? parsed.Self
        : undefined;
    const dns = typeof self?.DNSName === "string" ? self.DNSName : undefined;
    const ips = Array.isArray(self?.TailscaleIPs)
        ? (parsed.Self.TailscaleIPs ?? [])
        : [];
    if (dns && dns.length > 0) {
        return dns.replace(/\.$/, "");
    }
    const [firstIp] = ips;
    if (firstIp !== undefined) {
        return firstIp;
    }
    throw new Error("Could not determine Tailscale DNS or IP");
}
function isTransientTailscaleStatusError(error) {
    const record = readRecord(error);
    const detail = [
        error instanceof Error ? error.message : undefined,
        typeof record?.stderr === "string" ? record.stderr : undefined,
        typeof record?.stdout === "string" ? record.stdout : undefined,
    ]
        .filter((value) => Boolean(value))
        .join("\n")
        .toLowerCase();
    return (record?.timedOut === true ||
        detail.includes("failed to connect to local tailscale daemon") ||
        detail.includes("failed to connect to local tailscale service") ||
        detail.includes("connection refused") ||
        detail.includes("503 service unavailable"));
}
/**
 * Locate Tailscale binary using multiple strategies:
 * 1. PATH lookup (via which command)
 * 2. Known macOS app path
 * 3. find /Applications for Tailscale.app
 * 4. locate database (if available)
 *
 * @returns Path to Tailscale binary or null if not found
 */
export async function findTailscaleBinary() {
    // Helper to check if a binary exists and is executable
    const checkBinary = async (filePath) => {
        if (!filePath || !existsSync(filePath)) {
            return false;
        }
        try {
            await runExec(filePath, ["--version"], { timeoutMs: 3000 });
            return true;
        }
        catch {
            return false;
        }
    };
    // Strategy 1: which command
    try {
        const { stdout } = await runExec("which", ["tailscale"]);
        const fromPath = stdout.trim();
        if (fromPath && (await checkBinary(fromPath))) {
            return fromPath;
        }
    }
    catch {
        // which failed, continue
    }
    // Strategy 2: Known macOS app path
    const macAppPath = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    if (await checkBinary(macAppPath)) {
        return macAppPath;
    }
    // Strategy 3: find command in /Applications
    try {
        const { stdout } = await runExec("find", [
            "/Applications",
            "-maxdepth",
            "3",
            "-name",
            "Tailscale",
            "-path",
            "*/Tailscale.app/Contents/MacOS/Tailscale",
        ], { timeoutMs: 5000 });
        const found = stdout.trim().split("\n")[0];
        if (found && (await checkBinary(found))) {
            return found;
        }
    }
    catch {
        // find failed, continue
    }
    // Strategy 4: locate command
    try {
        const { stdout } = await runExec("locate", ["Tailscale.app"]);
        const candidates = stdout
            .trim()
            .split("\n")
            .filter((line) => line.includes("/Tailscale.app/Contents/MacOS/Tailscale"));
        for (const candidate of candidates) {
            if (await checkBinary(candidate)) {
                return candidate;
            }
        }
    }
    catch {
        // locate failed, continue
    }
    return null;
}
export async function getTailnetHostname(exec = runExec, detectedBinary) {
    // Derive tailnet hostname (or IP fallback) from tailscale status JSON.
    const candidates = detectedBinary
        ? [detectedBinary]
        : ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
    let lastError;
    for (const candidate of candidates) {
        if (candidate.startsWith("/") && !existsSync(candidate)) {
            continue;
        }
        try {
            const { stdout } = await exec(candidate, ["status", "--json"], {
                timeoutMs: 5000,
                maxBuffer: 400000,
            });
            return tailnetHostnameFromStatus(stdout ? parsePossiblyNoisyJsonObject(stdout) : {});
        }
        catch (err) {
            lastError = err;
        }
    }
    throw toErrorObject(lastError ?? new Error("Could not determine Tailscale DNS or IP"), "Non-Error thrown");
}
/**
 * Get the Tailscale binary command to use.
 * Returns a cached detected binary or the default "tailscale" command.
 */
let cachedTailscaleBinary = null;
function getTestTailscaleBinaryOverride(env = process.env) {
    if (!isVitestRuntimeEnv(env)) {
        return null;
    }
    const forcedBinary = env.OPENCLAW_TEST_TAILSCALE_BINARY?.trim();
    return forcedBinary || null;
}
async function getTailscaleBinary() {
    const forcedBinary = getTestTailscaleBinaryOverride();
    if (forcedBinary) {
        cachedTailscaleBinary = forcedBinary;
        return forcedBinary;
    }
    if (cachedTailscaleBinary) {
        return cachedTailscaleBinary;
    }
    cachedTailscaleBinary = await findTailscaleBinary();
    return cachedTailscaleBinary ?? "tailscale";
}
function resolveTailscaleRouteOwnerUrl(currentModuleUrl = import.meta.url) {
    const currentPath = fileURLToPath(currentModuleUrl);
    const normalized = currentPath.replaceAll(path.sep, "/");
    const distMarker = "/dist/";
    const distIndex = normalized.lastIndexOf(distMarker);
    if (distIndex >= 0) {
        const distRoot = currentPath.slice(0, distIndex + distMarker.length);
        return pathToFileURL(path.join(distRoot, "infra", "tailscale-route-owner.worker.js"));
    }
    const extension = path.extname(currentPath) || ".js";
    return new URL(`./tailscale-route-owner.worker${extension}`, currentModuleUrl);
}
function isPort443RouteConflict(message) {
    return /listener already exists for port 443/i.test(`${message.stderr}\n${message.stdout}`);
}
function routeClaimError(message) {
    if (isPort443RouteConflict(message)) {
        return new TailscaleRouteOwnershipConflictError();
    }
    const detail = [message.stderr.trim(), message.stdout.trim()].find(Boolean);
    return Object.assign(new Error(detail || "Tailscale route owner exited before claiming route"), {
        code: message.code,
        stdout: message.stdout,
        stderr: message.stderr,
    });
}
function waitWithTimeout(promise, timeoutMs) {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs);
        timer.unref?.();
        void promise.then(() => {
            clearTimeout(timer);
            resolve(true);
        }, () => {
            clearTimeout(timer);
            resolve(true);
        });
    });
}
async function startTailscaleRouteOwner(argv) {
    const workerUrl = resolveTailscaleRouteOwnerUrl();
    const execArgv = workerUrl.pathname.endsWith(".ts") ? ["--import", "tsx"] : undefined;
    const worker = fork(fileURLToPath(workerUrl), [TAILSCALE_ROUTE_OWNER_ARG, JSON.stringify({ argv })], {
        execArgv,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let routePid;
    let ready = false;
    let active = false;
    let stopping = false;
    let startupSettled = false;
    let failure;
    let resolveExit;
    const exited = new Promise((resolve) => {
        resolveExit = resolve;
    });
    const startup = new Promise((resolve, reject) => {
        const settle = (error) => {
            if (startupSettled) {
                return;
            }
            startupSettled = true;
            clearTimeout(startupTimer);
            if (error) {
                reject(error);
            }
            else {
                resolve();
            }
        };
        const startupTimer = setTimeout(() => settle(new Error("Tailscale route claim did not become ready within 15 seconds")), TAILSCALE_ROUTE_START_TIMEOUT_MS);
        startupTimer.unref?.();
        worker.on("message", (message) => {
            const event = readRecord(message);
            if (!event) {
                return;
            }
            if (event.type === "spawned") {
                if (typeof event.pid !== "number") {
                    return;
                }
                routePid = event.pid;
            }
            else if (event.type === "ready") {
                ready = true;
                active = true;
                settle();
            }
            else if (event.type === "failed") {
                if ((event.code !== null && typeof event.code !== "number") ||
                    typeof event.stdout !== "string" ||
                    typeof event.stderr !== "string") {
                    return;
                }
                failure = routeClaimError({
                    code: event.code,
                    stdout: event.stdout,
                    stderr: event.stderr,
                });
                if (!ready) {
                    settle(failure);
                }
            }
        });
        worker.once("error", (error) => settle(toErrorObject(error, "Tailscale route owner failed")));
        worker.once("exit", (code, signal) => {
            active = false;
            resolveExit();
            if (!ready) {
                settle(failure ??
                    new Error(`Tailscale route owner exited before readiness (${signal ? `signal ${signal}` : `code ${code ?? "unknown"}`})`));
            }
        });
    });
    const stop = async () => {
        if (stopping) {
            await exited;
            return;
        }
        stopping = true;
        if (worker.connected) {
            try {
                worker.send({ type: "stop" }, () => undefined);
            }
            catch {
                worker.kill("SIGTERM");
            }
        }
        else {
            worker.kill("SIGTERM");
        }
        if (await waitWithTimeout(exited, TAILSCALE_ROUTE_STOP_TIMEOUT_MS)) {
            return;
        }
        if (routePid) {
            signalProcessTree(routePid, "SIGKILL", { detached: process.platform !== "win32" });
        }
        worker.kill("SIGKILL");
        await exited;
    };
    try {
        await startup;
        return { exited, isActive: () => active, stop };
    }
    catch (error) {
        await stop();
        throw failure ?? error;
    }
}
export async function claimTailscaleRoute(mode, target) {
    const tailscaleBin = await getTailscaleBinary();
    const args = [mode, "--yes", "--bg=false", `${target}`];
    try {
        return await startTailscaleRouteOwner([tailscaleBin, ...args]);
    }
    catch (error) {
        if (!isPermissionDeniedError(error)) {
            throw error;
        }
        return await startTailscaleRouteOwner(["sudo", "-n", tailscaleBin, ...args]);
    }
}
/** Resolve the hostname after Serve startup, while the local daemon may still be settling. */
export async function getTailnetHostnameAfterServe(exec = runExec) {
    const candidate = await getTailscaleBinary();
    const parsed = await retryAsync(async () => {
        const { stdout } = await exec(candidate, ["status", "--json"], {
            timeoutMs: 5000,
            maxBuffer: 400000,
            // Hostname discovery is best-effort. Avoid scary command-failure logs while the
            // local daemon settles after Serve configuration.
            logOutput: false,
        });
        return stdout ? parsePossiblyNoisyJsonObject(stdout) : {};
    }, {
        attempts: TAILSCALE_STATUS_ATTEMPTS,
        minDelayMs: TAILSCALE_STATUS_RETRY_DELAY_MS,
        maxDelayMs: TAILSCALE_STATUS_RETRY_DELAY_MS,
        jitter: 0,
        shouldRetry: isTransientTailscaleStatusError,
    });
    return tailnetHostnameFromStatus(parsed);
}
const whoisCache = new Map();
function extractExecErrorText(err) {
    const errOutput = err;
    const stdout = typeof errOutput.stdout === "string" ? errOutput.stdout : "";
    const stderr = typeof errOutput.stderr === "string" ? errOutput.stderr : "";
    const message = typeof errOutput.message === "string" ? errOutput.message : "";
    const code = typeof errOutput.code === "string" ? errOutput.code : "";
    return { stdout, stderr, message, code };
}
function isPermissionDeniedError(err) {
    const { stdout, stderr, message, code } = extractExecErrorText(err);
    if (code.toUpperCase() === "EACCES") {
        return true;
    }
    const combined = normalizeLowercaseStringOrEmpty(`${stdout}\n${stderr}\n${message}`);
    return (combined.includes("permission denied") ||
        combined.includes("access denied") ||
        combined.includes("operation not permitted") ||
        combined.includes("not permitted") ||
        combined.includes("requires root") ||
        combined.includes("must be run as root") ||
        combined.includes("must be run with sudo") ||
        combined.includes("requires sudo") ||
        combined.includes("need sudo"));
}
export async function hasTailscaleFunnelRouteForPort(port, exec = runExec) {
    const tailscaleBin = await getTailscaleBinary();
    const { stdout } = await exec(tailscaleBin, ["funnel", "status", "--json"], {
        maxBuffer: 200000,
        timeoutMs: 5000,
    });
    const parsed = stdout ? parsePossiblyNoisyJsonObject(stdout) : {};
    return tailscaleFunnelStatusCoversPort(parsed, port);
}
const TAILSCALE_LOOPBACK_PROXY_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
function tailscaleFunnelStatusCoversPort(status, port) {
    for (const proxy of funnelStatusBackendsForPort(status)) {
        if (tailscaleProxyMatchesLoopbackPort(proxy, port)) {
            return true;
        }
    }
    return false;
}
function tailscaleProxyMatchesLoopbackPort(proxy, port) {
    // Tailscale stores the Proxy field as a full URL string (e.g.
    // "http://127.0.0.1:18789", "http://127.0.0.1:18789/",
    // "https+insecure://localhost:18789/api"), or as the bare forms accepted
    // by `tailscale funnel/serve` ("localhost:18789", "18789"). Strip any
    // RFC 3986 scheme (ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) "://") and
    // any trailing path before host/port match — covers documented Tailscale
    // target schemes such as `http`, `https`, and `https+insecure`.
    const stripped = proxy.replace(/^[a-z][a-z0-9+\-.]*:\/\//i, "").replace(/\/.*$/, "");
    if (stripped === String(port)) {
        return true;
    }
    const sep = stripped.lastIndexOf(":");
    if (sep < 0) {
        return false;
    }
    const host = stripped.slice(0, sep);
    const portStr = stripped.slice(sep + 1);
    if (portStr !== String(port)) {
        return false;
    }
    return TAILSCALE_LOOPBACK_PROXY_HOSTS.has(host);
}
function funnelStatusBackendsForPort(status) {
    const backends = new Set();
    const allowFunnel = status.AllowFunnel ?? {};
    const enabledHosts = new Set(Object.entries(allowFunnel)
        .filter(([, value]) => value === true)
        .map(([host]) => host));
    if (enabledHosts.size === 0) {
        return backends;
    }
    const web = status.Web;
    if (!web || typeof web !== "object") {
        return backends;
    }
    for (const [host, handlers] of Object.entries(web)) {
        if (!enabledHosts.has(host)) {
            continue;
        }
        if (!handlers || typeof handlers !== "object") {
            continue;
        }
        const handlerEntries = handlers.Handlers;
        if (!handlerEntries || typeof handlerEntries !== "object") {
            continue;
        }
        for (const handler of Object.values(handlerEntries)) {
            const proxy = handler?.Proxy;
            if (typeof proxy === "string" && proxy.length > 0) {
                backends.add(proxy);
            }
        }
    }
    return backends;
}
function parseWhoisIdentity(payload) {
    const userProfile = readRecord(payload.UserProfile) ?? readRecord(payload.userProfile) ?? readRecord(payload.User);
    const login = normalizeOptionalString(userProfile?.LoginName) ??
        normalizeOptionalString(userProfile?.Login) ??
        normalizeOptionalString(userProfile?.login) ??
        normalizeOptionalString(payload.LoginName) ??
        normalizeOptionalString(payload.login);
    if (!login) {
        return null;
    }
    const name = normalizeOptionalString(userProfile?.DisplayName) ??
        normalizeOptionalString(userProfile?.Name) ??
        normalizeOptionalString(userProfile?.displayName) ??
        normalizeOptionalString(payload.DisplayName) ??
        normalizeOptionalString(payload.name);
    return { login, name };
}
function readCachedWhois(ip, now) {
    const validNow = asDateTimestampMs(now);
    if (validNow === undefined) {
        return undefined;
    }
    const cached = whoisCache.get(ip);
    if (!cached) {
        return undefined;
    }
    const expiresAt = asDateTimestampMs(cached.expiresAt);
    if (expiresAt === undefined || expiresAt <= validNow) {
        whoisCache.delete(ip);
        return undefined;
    }
    return cached.value;
}
function writeCachedWhois(ip, value, ttlMs) {
    const expiresAt = resolveExpiresAtMsFromDurationMs(ttlMs);
    if (expiresAt !== undefined) {
        whoisCache.set(ip, { value, expiresAt });
    }
}
export async function readTailscaleWhoisIdentity(ip, exec = runExec, opts) {
    const normalized = ip.trim();
    if (!normalized) {
        return null;
    }
    const now = Date.now();
    const cached = readCachedWhois(normalized, now);
    if (cached !== undefined) {
        return cached;
    }
    const cacheTtlMs = opts?.cacheTtlMs ?? 60000;
    const errorTtlMs = opts?.errorTtlMs ?? 5000;
    try {
        const tailscaleBin = await getTailscaleBinary();
        const result = await exec(tailscaleBin, ["whois", "--json", normalized], {
            timeoutMs: opts?.timeoutMs ?? 5000,
            maxBuffer: 200000,
        });
        const parsed = result.stdout ? parsePossiblyNoisyJsonObject(result.stdout) : {};
        const identity = parseWhoisIdentity(parsed);
        writeCachedWhois(normalized, identity, cacheTtlMs);
        return identity;
    }
    catch {
        writeCachedWhois(normalized, null, errorTtlMs);
        return null;
    }
}
