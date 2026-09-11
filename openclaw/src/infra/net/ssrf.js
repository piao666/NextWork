// SSRF policy helpers validate hostnames/IP literals, build pinned DNS lookups,
// and create dispatcher policies for guarded network fetches.
import { lookup as dnsLookupCb } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import { extractEmbeddedIpv4FromIpv6, isCloudMetadataIpAddress, isBlockedSpecialUseIpv4Address, isBlockedSpecialUseIpv6Address, isCanonicalDottedDecimalIPv4, isLinkLocalIpAddress, isLoopbackIpAddress, isIpv4Address, isLegacyIpv4Literal, parseCanonicalIpAddress, parseLooseIpAddress, } from "@openclaw/net-policy/ip";
import { expectDefined } from "@openclaw/normalization-core";
import { normalizeUniqueStringEntries } from "@openclaw/normalization-core/string-normalization";
import { createDeferredCore } from "../../shared/deferred.js";
import { normalizeHostname } from "./hostname.js";
import { createHttp1Agent, createHttp1EnvHttpProxyAgent, createHttp1ProxyAgent, } from "./undici-runtime.js";
const DISPATCHER_CLOSE_TIMEOUT_MS = 100;
export class SsrFBlockedError extends Error {
    constructor(message) {
        super(message);
        this.name = "SsrFBlockedError";
    }
}
function normalizeSsrFPolicyHostnames(values) {
    return normalizePolicyHostnames(values).toSorted();
}
function normalizePolicyHostnames(values) {
    return normalizeUniqueStringEntries(values?.map((value) => normalizeHostname(value)));
}
function normalizeSsrFPolicyForComparison(policy) {
    // Policy equality needs deterministic set ordering and normalized host/origin
    // forms so equivalent operator config compares equal.
    if (!policy) {
        return null;
    }
    return {
        allowPrivateNetwork: policy.allowPrivateNetwork === true,
        dangerouslyAllowPrivateNetwork: policy.dangerouslyAllowPrivateNetwork === true,
        allowRfc2544BenchmarkRange: policy.allowRfc2544BenchmarkRange === true,
        allowIpv6UniqueLocalRange: policy.allowIpv6UniqueLocalRange === true,
        allowedHostnames: normalizeSsrFPolicyHostnames(policy.allowedHostnames),
        allowedOrigins: normalizeSsrFPolicyOrigins(policy.allowedOrigins),
        hostnameAllowlist: [...normalizeHostnameAllowlist(policy.hostnameAllowlist)].toSorted(),
    };
}
export function isSameSsrFPolicy(a, b) {
    return (JSON.stringify(normalizeSsrFPolicyForComparison(a)) ===
        JSON.stringify(normalizeSsrFPolicyForComparison(b)));
}
export function mergeSsrFPolicies(...policies) {
    const merged = {};
    for (const policy of policies) {
        if (!policy) {
            continue;
        }
        if (policy.allowPrivateNetwork) {
            merged.allowPrivateNetwork = true;
        }
        if (policy.dangerouslyAllowPrivateNetwork) {
            merged.dangerouslyAllowPrivateNetwork = true;
        }
        if (policy.allowRfc2544BenchmarkRange) {
            merged.allowRfc2544BenchmarkRange = true;
        }
        if (policy.allowIpv6UniqueLocalRange) {
            merged.allowIpv6UniqueLocalRange = true;
        }
        if (policy.allowedHostnames?.length) {
            merged.allowedHostnames = Array.from(new Set([...(merged.allowedHostnames ?? []), ...policy.allowedHostnames]));
        }
        if (policy.allowedOrigins?.length) {
            merged.allowedOrigins = Array.from(new Set([...(merged.allowedOrigins ?? []), ...policy.allowedOrigins]));
        }
        if (policy.hostnameAllowlist?.length) {
            merged.hostnameAllowlist = Array.from(new Set([...(merged.hostnameAllowlist ?? []), ...policy.hostnameAllowlist]));
        }
    }
    return Object.keys(merged).length > 0 ? merged : undefined;
}
export function ssrfPolicyFromHttpBaseUrlAllowedHostname(baseUrl) {
    const trimmed = baseUrl.trim();
    if (!trimmed) {
        return undefined;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return undefined;
        }
        return { allowedHostnames: [parsed.hostname] };
    }
    catch {
        return undefined;
    }
}
function normalizeSsrFPolicyOrigin(value) {
    const trimmed = value.trim();
    if (!trimmed) {
        return undefined;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return undefined;
        }
        parsed.hostname = parsed.hostname.replace(/\.+$/, "");
        return parsed.origin.toLowerCase();
    }
    catch {
        return undefined;
    }
}
function normalizeSsrFPolicyOrigins(values) {
    if (!values || values.length === 0) {
        return [];
    }
    return Array.from(new Set(values
        .map((value) => normalizeSsrFPolicyOrigin(value))
        .filter((value) => Boolean(value)))).toSorted();
}
export function ssrfPolicyFromHttpBaseUrlAllowedOrigin(baseUrl) {
    const origin = normalizeSsrFPolicyOrigin(baseUrl);
    return origin ? { allowedOrigins: [origin] } : undefined;
}
export function ssrfPolicyFromHttpBaseUrlFakeIpHostnameAllowlist(baseUrl) {
    const trimmed = baseUrl.trim();
    if (!trimmed) {
        return undefined;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return undefined;
        }
        return {
            allowRfc2544BenchmarkRange: true,
            allowIpv6UniqueLocalRange: true,
            hostnameAllowlist: [parsed.hostname],
        };
    }
    catch {
        return undefined;
    }
}
const BLOCKED_HOSTNAMES = new Set([
    "localhost",
    "localhost.localdomain",
    "metadata.google.internal",
]);
function normalizeHostnameSet(values) {
    return new Set(normalizePolicyHostnames(values));
}
export function normalizeHostnameAllowlist(values) {
    return normalizePolicyHostnames(values).filter((value) => value !== "*" && value !== "*.");
}
export function isPrivateNetworkAllowedByPolicy(policy) {
    return policy?.dangerouslyAllowPrivateNetwork === true || policy?.allowPrivateNetwork === true;
}
function shouldSkipPrivateNetworkChecks(hostname, policy) {
    return (isPrivateNetworkAllowedByPolicy(policy) ||
        normalizeHostnameSet(policy?.allowedHostnames).has(hostname));
}
export function resolveSsrFPolicyForUrl(url, policy) {
    // allowedOrigins trust only the current request hostname for the matching
    // origin; redirects must re-evaluate against their own URL.
    if (!policy?.allowedOrigins?.length) {
        return policy;
    }
    const requestOrigin = normalizeSsrFPolicyOrigin(url.toString());
    if (!requestOrigin ||
        !normalizeSsrFPolicyOrigins(policy.allowedOrigins).includes(requestOrigin)) {
        return policy;
    }
    return {
        ...policy,
        allowedHostnames: Array.from(new Set([...(policy.allowedHostnames ?? []), normalizeHostname(url.hostname)])),
    };
}
function resolveIpv4SpecialUseBlockOptions(policy) {
    return {
        allowRfc2544BenchmarkRange: policy?.allowRfc2544BenchmarkRange === true,
    };
}
function resolveIpv6SpecialUseBlockOptions(policy) {
    return {
        allowUniqueLocalRange: policy?.allowIpv6UniqueLocalRange === true,
    };
}
export function isHostnameAllowedByPattern(hostname, pattern) {
    if (pattern.startsWith("*.")) {
        const suffix = pattern.slice(2);
        if (!suffix || hostname === suffix) {
            return false;
        }
        return hostname.endsWith(`.${suffix}`);
    }
    return hostname === pattern;
}
export function matchesHostnameAllowlist(hostname, allowlist) {
    if (allowlist.length === 0) {
        return true;
    }
    return allowlist.some((pattern) => isHostnameAllowedByPattern(hostname, pattern));
}
function looksLikeUnsupportedIpv4Literal(address) {
    const parts = address.split(".");
    if (parts.length === 0 || parts.length > 4) {
        return false;
    }
    if (parts.some((part) => part.length === 0)) {
        return true;
    }
    // Tighten only "ipv4-ish" literals (numbers + optional 0x prefix). Hostnames like
    // "example.com" must stay in hostname policy handling and not be treated as malformed IPs.
    return parts.every((part) => /^[0-9]+$/.test(part) || /^0x/i.test(part));
}
// Returns true for private/internal and special-use non-global addresses.
export function isPrivateIpAddress(address, policy) {
    const normalized = normalizeHostname(address);
    if (!normalized) {
        return false;
    }
    const blockOptions = resolveIpv4SpecialUseBlockOptions(policy);
    const ipv6BlockOptions = resolveIpv6SpecialUseBlockOptions(policy);
    const strictIp = parseCanonicalIpAddress(normalized);
    if (strictIp) {
        if (isIpv4Address(strictIp)) {
            return isBlockedSpecialUseIpv4Address(strictIp, blockOptions);
        }
        if (isBlockedSpecialUseIpv6Address(strictIp, ipv6BlockOptions)) {
            return true;
        }
        const embeddedIpv4 = extractEmbeddedIpv4FromIpv6(strictIp);
        return embeddedIpv4 ? isBlockedSpecialUseIpv4Address(embeddedIpv4, blockOptions) : false;
    }
    // Security-critical parse failures should fail closed for any malformed IPv6 literal.
    if (normalized.includes(":") && !parseLooseIpAddress(normalized)) {
        return true;
    }
    if (!isCanonicalDottedDecimalIPv4(normalized) && isLegacyIpv4Literal(normalized)) {
        return true;
    }
    if (looksLikeUnsupportedIpv4Literal(normalized)) {
        return true;
    }
    return false;
}
export function isBlockedHostname(hostname) {
    const normalized = normalizeHostname(hostname);
    if (!normalized) {
        return false;
    }
    return isBlockedHostnameNormalized(normalized);
}
function isBlockedHostnameNormalized(normalized) {
    if (BLOCKED_HOSTNAMES.has(normalized)) {
        return true;
    }
    return (normalized.endsWith(".localhost") ||
        normalized.endsWith(".local") ||
        normalized.endsWith(".internal"));
}
export function isBlockedHostnameOrIp(hostname, policy) {
    const normalized = normalizeHostname(hostname);
    if (!normalized) {
        return false;
    }
    return isBlockedHostnameNormalized(normalized) || isPrivateIpAddress(normalized, policy);
}
const BLOCKED_HOST_OR_IP_MESSAGE = "Blocked hostname or private/internal/special-use IP address";
const BLOCKED_RESOLVED_IP_MESSAGE = "Blocked: resolves to private/internal/special-use IP address";
function assertAllowedHostOrIpOrThrow(hostnameOrIp, policy) {
    if (isBlockedHostnameOrIp(hostnameOrIp, policy)) {
        throw new SsrFBlockedError(BLOCKED_HOST_OR_IP_MESSAGE);
    }
}
function resolveHostnamePolicyChecks(hostname, policy) {
    const normalized = normalizeHostname(hostname);
    if (!normalized) {
        throw new Error("Invalid hostname");
    }
    const hostnameAllowlist = normalizeHostnameAllowlist(policy?.hostnameAllowlist);
    const skipPrivateNetworkChecks = shouldSkipPrivateNetworkChecks(normalized, policy);
    if (!matchesHostnameAllowlist(normalized, hostnameAllowlist)) {
        throw new SsrFBlockedError(`Domain policy: Blocked hostname (not in allowlist): ${hostname}. Permitted hostname patterns: ${hostnameAllowlist.join(", ")}. Try a URL on a permitted domain.`);
    }
    if (!skipPrivateNetworkChecks) {
        // Fail fast for literal hosts/IPs before any DNS lookup side-effects.
        assertAllowedHostOrIpOrThrow(normalized, policy);
    }
    return { normalized, skipPrivateNetworkChecks };
}
function assertAllowedResolvedAddressesOrThrow(results, policy) {
    for (const entry of results) {
        // Reuse the exact same host/IP classifier as the pre-DNS check to avoid drift.
        if (isBlockedHostnameOrIp(entry.address, policy)) {
            throw new SsrFBlockedError(BLOCKED_RESOLVED_IP_MESSAGE);
        }
    }
}
function isLoopbackIpAddressIncludingEmbeddedIpv4(address) {
    // Keep this stricter SSRF classifier local: locality/auth callers intentionally
    // recognize only canonical loopback forms, while DNS answers need all encodings.
    if (isLoopbackIpAddress(address)) {
        return true;
    }
    const parsed = parseCanonicalIpAddress(address);
    if (!parsed || isIpv4Address(parsed)) {
        return false;
    }
    return extractEmbeddedIpv4FromIpv6(parsed)?.range() === "loopback";
}
function isUnspecifiedIpAddressIncludingEmbeddedIpv4(address) {
    const parsed = parseCanonicalIpAddress(address);
    if (!parsed) {
        return false;
    }
    if (isIpv4Address(parsed)) {
        return parsed.range() === "unspecified";
    }
    if (parsed.range() === "unspecified") {
        return true;
    }
    if (parsed.range() === "loopback") {
        return false;
    }
    return extractEmbeddedIpv4FromIpv6(parsed)?.range() === "unspecified";
}
function isBlockedTrustedResolvedIpv6Address(address) {
    const parsed = parseCanonicalIpAddress(address);
    if (!parsed || isIpv4Address(parsed)) {
        return false;
    }
    // Trusted exact-origin DNS may still allow ULA/private hosts, but policy can
    // block unicast-shaped IPv6 ranges that narrower rebound helpers cannot see.
    const range = parsed.range();
    if (range !== "unicast" && range !== "rfc6052") {
        return false;
    }
    return isBlockedSpecialUseIpv6Address(parsed);
}
function isExplicitLoopbackHostname(hostname) {
    return (hostname === "localhost" ||
        hostname === "localhost.localdomain" ||
        hostname.endsWith(".localhost") ||
        isLoopbackIpAddressIncludingEmbeddedIpv4(hostname));
}
function assertAllowedTrustedHostnameResolvedAddressesOrThrow(results, hostname) {
    const isLoopbackAllowed = isExplicitLoopbackHostname(hostname);
    for (const entry of results) {
        if (isUnspecifiedIpAddressIncludingEmbeddedIpv4(entry.address) ||
            (!isLoopbackAllowed && isLoopbackIpAddressIncludingEmbeddedIpv4(entry.address)) ||
            isBlockedTrustedResolvedIpv6Address(entry.address) ||
            isLinkLocalIpAddress(entry.address) ||
            isCloudMetadataIpAddress(entry.address)) {
            throw new SsrFBlockedError(BLOCKED_RESOLVED_IP_MESSAGE);
        }
    }
}
function normalizeLookupResults(results) {
    if (Array.isArray(results)) {
        return results;
    }
    return [results];
}
export function createPinnedLookup(params) {
    const normalizedHost = normalizeHostname(params.hostname);
    if (params.addresses.length === 0) {
        throw new Error(`Pinned lookup requires at least one address for ${params.hostname}`);
    }
    const fallback = params.fallback ?? dnsLookupCb;
    const records = params.addresses.map((address) => ({
        address,
        family: address.includes(":") ? 6 : 4,
    }));
    const ipv4Records = records.filter((entry) => entry.family === 4);
    const automaticRecords = ipv4Records.length > 0 ? ipv4Records : records;
    let index = 0;
    return ((host, options, callback) => {
        const cb = typeof options === "function" ? options : callback;
        if (!cb) {
            return;
        }
        const normalized = normalizeHostname(host);
        if (!normalized || normalized !== normalizedHost) {
            if (typeof options === "function" || options === undefined) {
                return fallback(host, cb);
            }
            if (typeof options === "number") {
                return fallback(host, options, cb);
            }
            return fallback(host, options, cb);
        }
        const opts = typeof options === "object" && options !== null
            ? options
            : {};
        const requestedFamily = typeof options === "number" ? options : typeof opts.family === "number" ? opts.family : 0;
        const candidates = requestedFamily === 4 || requestedFamily === 6
            ? records.filter((entry) => entry.family === requestedFamily)
            : automaticRecords;
        const usable = candidates.length > 0 ? candidates : automaticRecords;
        // Match dns.lookup's asynchronous callback contract so connection errors
        // cannot fire before the socket owner attaches its error listener.
        if (opts.all) {
            process.nextTick(() => {
                cb(null, usable);
            });
            return;
        }
        const chosen = expectDefined(usable[index % usable.length], "usable entry at index % usable.length");
        index += 1;
        process.nextTick(() => {
            cb(null, chosen.address, chosen.family);
        });
    });
}
function dedupeAndPreferIpv4(results) {
    const seen = new Set();
    const ipv4 = [];
    const otherFamilies = [];
    for (const entry of results) {
        if (seen.has(entry.address)) {
            continue;
        }
        seen.add(entry.address);
        if (entry.family === 4) {
            ipv4.push(entry.address);
            continue;
        }
        otherFamilies.push(entry.address);
    }
    return [...ipv4, ...otherFamilies];
}
export async function resolvePinnedHostnameWithPolicy(hostname, params = {}) {
    params.signal?.throwIfAborted();
    const { normalized, skipPrivateNetworkChecks } = resolveHostnamePolicyChecks(hostname, params.policy);
    const lookupFn = params.lookupFn ?? dnsLookup;
    const results = normalizeLookupResults(await runAbortablePreflight(() => lookupFn(normalized, { all: true }), params.signal));
    params.signal?.throwIfAborted();
    if (results.length === 0) {
        throw new Error(`Unable to resolve hostname: ${hostname}`);
    }
    if (!skipPrivateNetworkChecks) {
        // Phase 2: re-check DNS answers so public hostnames cannot pivot to private targets.
        assertAllowedResolvedAddressesOrThrow(results, params.policy);
    }
    else if (!isPrivateNetworkAllowedByPolicy(params.policy)) {
        // Exact-host trust may allow RFC1918/tailnet/private-DNS provider targets, but
        // it must not turn metadata/link-local DNS rebinding into an implicit allow.
        assertAllowedTrustedHostnameResolvedAddressesOrThrow(results, normalized);
    }
    // Prefer addresses returned as IPv4 by DNS family metadata before other
    // families so Happy Eyeballs and pinned round-robin both attempt IPv4 first.
    const addresses = dedupeAndPreferIpv4(results);
    if (addresses.length === 0) {
        throw new Error(`Unable to resolve hostname: ${hostname}`);
    }
    return {
        hostname: normalized,
        addresses,
        lookup: createPinnedLookup({ hostname: normalized, addresses }),
    };
}
async function runAbortablePreflight(run, signal) {
    if (!signal) {
        return await run();
    }
    signal.throwIfAborted();
    const aborted = createDeferredCore();
    const onAbort = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        // Node lookup cannot cancel getaddrinfo. Stop waiting, observe late failures,
        // and remove the listener whether DNS or cancellation settles first.
        return await Promise.race([aborted.promise, run()]);
    }
    finally {
        signal.removeEventListener("abort", onAbort);
    }
}
export function assertHostnameAllowedWithPolicy(hostname, policy) {
    return resolveHostnamePolicyChecks(hostname, policy).normalized;
}
export async function resolvePinnedHostname(hostname, lookupFn = dnsLookup) {
    return await resolvePinnedHostnameWithPolicy(hostname, { lookupFn });
}
function withPinnedLookup(lookup, connect) {
    return connect ? { ...connect, lookup } : { lookup };
}
function resolvePinnedDispatcherLookup(pinned, override, policy) {
    if (!override) {
        return pinned.lookup;
    }
    const normalizedOverrideHost = normalizeHostname(override.hostname);
    if (!normalizedOverrideHost || normalizedOverrideHost !== pinned.hostname) {
        throw new Error(`Pinned dispatcher override hostname mismatch: expected ${pinned.hostname}, got ${override.hostname}`);
    }
    const records = override.addresses.map((address) => ({
        address,
        family: address.includes(":") ? 6 : 4,
    }));
    if (!shouldSkipPrivateNetworkChecks(pinned.hostname, policy)) {
        assertAllowedResolvedAddressesOrThrow(records, policy);
    }
    else if (!isPrivateNetworkAllowedByPolicy(policy)) {
        assertAllowedTrustedHostnameResolvedAddressesOrThrow(records, pinned.hostname);
    }
    return createPinnedLookup({
        hostname: pinned.hostname,
        addresses: [...override.addresses],
        fallback: pinned.lookup,
    });
}
export function createPinnedDispatcher(pinned, policy, ssrfPolicy, timeoutMs) {
    const lookup = resolvePinnedDispatcherLookup(pinned, policy?.pinnedHostname, ssrfPolicy);
    if (!policy || policy.mode === "direct") {
        return createHttp1Agent({ connect: withPinnedLookup(lookup, policy?.connect) }, timeoutMs);
    }
    if (policy.mode === "env-proxy") {
        return createHttp1EnvHttpProxyAgent({
            connect: withPinnedLookup(lookup, policy.connect),
            ...(policy.proxyTls ? { proxyTls: { ...policy.proxyTls } } : {}),
        }, timeoutMs);
    }
    const proxyUrl = policy.proxyUrl.trim();
    const requestTls = withPinnedLookup(lookup, policy.proxyTls);
    if (!requestTls) {
        return createHttp1ProxyAgent({ uri: proxyUrl }, timeoutMs);
    }
    return createHttp1ProxyAgent({
        uri: proxyUrl,
        // `PinnedDispatcherPolicy.proxyTls` historically carried target-hop
        // transport hints for explicit proxies. Translate that to undici's
        // `requestTls` so HTTPS proxy tunnels keep the pinned DNS lookup.
        requestTls,
    }, timeoutMs);
}
function destroyDispatcher(candidate) {
    try {
        candidate.destroy?.();
    }
    catch {
        // ignore dispatcher cleanup errors
    }
}
async function waitForDispatcherClose(candidate) {
    const close = candidate.close;
    if (typeof close !== "function") {
        destroyDispatcher(candidate);
        return;
    }
    let timeout;
    try {
        await Promise.race([
            Promise.resolve(close.call(candidate)),
            new Promise((resolve) => {
                timeout = setTimeout(() => {
                    timeout = undefined;
                    destroyDispatcher(candidate);
                    resolve();
                }, DISPATCHER_CLOSE_TIMEOUT_MS);
                timeout.unref?.();
            }),
        ]);
    }
    catch (err) {
        destroyDispatcher(candidate);
        throw err;
    }
    finally {
        if (timeout) {
            clearTimeout(timeout);
        }
    }
}
export async function closeDispatcher(dispatcher) {
    if (!dispatcher) {
        return;
    }
    const candidate = dispatcher;
    try {
        await waitForDispatcherClose(candidate);
    }
    catch {
        // ignore dispatcher cleanup errors
    }
}
export async function assertPublicHostname(hostname, lookupFn = dnsLookup) {
    await resolvePinnedHostname(hostname, lookupFn);
}
