import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { readNonBlankString } from "@openclaw/normalization-core/string-coerce";
import { isManagedGitHubProfileId } from "../config/github-identity-profile-id.js";
import { resolveStateDir } from "../config/paths.js";
import { isSecretRef, isValidEnvSecretRefId } from "../config/types.secrets.js";
import { runCommandBuffered } from "../process/exec.js";
import { normalizeAgentId } from "../routing/session-key.js";
import { resolveAgentConfig, resolveAgentWorkspaceDir } from "./agent-scope.js";
import { inspectGitHubOAuthRecord } from "./github-oauth-records.js";
const GITHUB_HOST = "github.com";
const PROFILE_COMMAND_TIMEOUT_MS = 15000;
const PROFILE_OUTPUT_LIMIT_BYTES = 32 * 1024;
const MANAGED_GITHUB_ROOT_SEGMENTS = ["credentials", "github"];
export class GitHubAccountMismatchError extends Error {
}
export function createManagedGitHubProfileId() {
    return `ghp_${randomBytes(16).toString("hex")}`;
}
export function resolveManagedGitHubProfileDir(params) {
    if (!isManagedGitHubProfileId(params.profileId)) {
        throw new Error("Managed GitHub profile id is invalid.");
    }
    const root = resolveManagedGitHubProfileRoot(params);
    return path.join(root, params.profileId);
}
export function resolveManagedGitHubProfileRoot(params) {
    const root = path.join(resolveStateDir(params.env), ...MANAGED_GITHUB_ROOT_SEGMENTS);
    return params.scope === "agent"
        ? path.join(root, "agents", resolveManagedGitHubAgentKey(params.agentId))
        : path.join(root, "system");
}
export function resolveManagedGitHubAgentKey(agentId) {
    return createHash("sha256").update(normalizeAgentId(agentId), "utf8").digest("hex");
}
export function resolveConfiguredGitHubToolIdentity(params) {
    return params.scope === "agent"
        ? resolveAgentConfig(params.config, params.agentId)?.tools?.github
        : params.config.tools?.github;
}
function resolveGitHubToolIdentity(params) {
    const agentOverride = resolveAgentConfig(params.config, params.agentId)?.tools?.github;
    const config = agentOverride ?? params.config.tools?.github;
    if (!config) {
        return { source: "system-detected" };
    }
    const source = agentOverride
        ? "agent-override"
        : "system-configured";
    return {
        source,
        config,
        profileDir: resolveManagedGitHubProfileDir({
            agentId: params.agentId,
            env: params.env,
            scope: source === "agent-override" ? "agent" : "system",
            profileId: config.profileId,
        }),
    };
}
function resolveScopedGitHubToolIdentity(params) {
    const config = resolveConfiguredGitHubToolIdentity(params);
    if (!config) {
        return params.scope === "system" ? { source: "system-detected" } : undefined;
    }
    const source = params.scope === "system" ? "system-configured" : "agent-override";
    return {
        source,
        config,
        profileDir: resolveManagedGitHubProfileDir({
            agentId: params.agentId,
            env: params.env,
            scope: params.scope,
            profileId: config.profileId,
        }),
    };
}
function localIdentityEnvironmentForIdentity(identity) {
    if (identity.source === "system-detected") {
        return {};
    }
    const author = identity.config.gitAuthor;
    const gitConfigEntries = Object.entries({
        ...(author?.name ? { "user.name": author.name } : {}),
        ...(author?.email ? { "user.email": author.email } : {}),
    });
    const gitConfigEnv = Object.fromEntries(gitConfigEntries.flatMap(([key, value], index) => [
        [`GIT_CONFIG_KEY_${index}`, key],
        [`GIT_CONFIG_VALUE_${index}`, value],
    ]));
    return {
        GH_CONFIG_DIR: identity.profileDir,
        ...(gitConfigEntries.length > 0
            ? { GIT_CONFIG_COUNT: String(gitConfigEntries.length), ...gitConfigEnv }
            : {}),
        ...(author?.name ? { GIT_AUTHOR_NAME: author.name, GIT_COMMITTER_NAME: author.name } : {}),
        ...(author?.email ? { GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_EMAIL: author.email } : {}),
    };
}
/** Prepares the non-secret child overlay and store exclusions once per agent run. */
export function prepareGitHubToolEnvironment(params) {
    const identity = resolveGitHubToolIdentity(params);
    const managedLocalIdentity = identity.source !== "system-detected";
    const previewToken = params.sourceConfig?.gateway?.controlUi?.github?.token ??
        params.config.gateway?.controlUi?.github?.token;
    const credentialScrubEnv = managedLocalIdentity
        ? { GH_TOKEN: "", GITHUB_TOKEN: "" }
        : {};
    const excludedStoreNames = [];
    if (isSecretRef(previewToken)) {
        if (previewToken.source === "env" && isValidEnvSecretRefId(previewToken.id)) {
            credentialScrubEnv[previewToken.id] = "";
        }
        else if (previewToken.source === "store") {
            credentialScrubEnv[previewToken.id] = "";
            excludedStoreNames.push(previewToken.id);
        }
    }
    return Object.freeze({
        credentialScrubEnv: Object.freeze(credentialScrubEnv),
        localIdentityEnv: Object.freeze({ ...localIdentityEnvironmentForIdentity(identity) }),
        excludedStoreNames: Object.freeze(excludedStoreNames),
        managedLocalIdentity,
    });
}
async function runIdentityCommand(argv, env, input, cwd) {
    return await runCommandBuffered(argv, {
        env: env ? { ...env } : {},
        input,
        cwd,
        timeoutMs: PROFILE_COMMAND_TIMEOUT_MS,
        maxOutputBytes: PROFILE_OUTPUT_LIMIT_BYTES,
    });
}
function parseAccount(stdout) {
    try {
        const value = JSON.parse(stdout.toString("utf8"));
        if (!isRecord(value)) {
            return undefined;
        }
        const accountId = value.id;
        const login = readNonBlankString(value.login)?.trim();
        if (!Number.isSafeInteger(accountId) || Number(accountId) <= 0 || !login) {
            return undefined;
        }
        return {
            accountId: Number(accountId),
            login,
            avatarUrl: readNonBlankString(value.avatarUrl)?.trim() ?? null,
        };
    }
    catch {
        return undefined;
    }
}
async function probeAccount(env) {
    const result = await runIdentityCommand([
        "gh",
        "api",
        "user",
        "--hostname",
        GITHUB_HOST,
        "--jq",
        "{id: .id, login: .login, avatarUrl: .avatar_url}",
    ], env);
    return {
        result,
        account: result.code === 0 ? parseAccount(result.stdout) : undefined,
    };
}
function isRateLimitedProbe(result) {
    if (result.code === 0) {
        return false;
    }
    const stderr = result.stderr.toString("utf8");
    return /\bHTTP 403\b/iu.test(stderr) && /(?:rate.?limit|abuse detection)/iu.test(stderr);
}
function isInvalidCredentialProbe(result) {
    if (result.code === 4) {
        return true;
    }
    const stderr = result.stderr.toString("utf8");
    return /\bHTTP 401\b|bad credentials|authentication required/iu.test(stderr);
}
async function readGitAuthor(env, cwd) {
    const result = await runIdentityCommand(["git", "config", "--null", "--get-regexp", "^user\\.(name|email)$"], env, undefined, cwd);
    const author = { name: null, email: null };
    if (result.code !== 0) {
        return author;
    }
    for (const entry of result.stdout.toString("utf8").split("\0")) {
        const separator = entry.indexOf("\n");
        if (separator < 0) {
            continue;
        }
        const key = entry.slice(0, separator);
        const value = readNonBlankString(entry.slice(separator + 1))?.trim() ?? null;
        if (key === "user.name") {
            author.name = value;
        }
        else if (key === "user.email") {
            author.email = value;
        }
    }
    return author;
}
async function isPrivateManagedGitHubProfile(profileDir) {
    try {
        const [profile, hosts] = await Promise.all([
            fs.lstat(profileDir),
            fs.lstat(path.join(profileDir, "hosts.yml")),
        ]);
        if (!profile.isDirectory() ||
            profile.isSymbolicLink() ||
            !hosts.isFile() ||
            hosts.isSymbolicLink()) {
            return false;
        }
        return (process.platform === "win32" || ((profile.mode & 0o077) === 0 && (hosts.mode & 0o077) === 0));
    }
    catch {
        return false;
    }
}
export async function resolveGitHubToolIdentityStatus(params) {
    const effectiveIdentity = resolveGitHubToolIdentity(params);
    const selectedIdentity = resolveScopedGitHubToolIdentity({
        ...params,
        scope: params.selectedScope,
    });
    const effective = await resolveGitHubIdentityFacts({ ...params, identity: effectiveIdentity });
    const selectedMatchesEffective = selectedIdentity?.source === effectiveIdentity.source &&
        (selectedIdentity?.source === "system-detected" ||
            (effectiveIdentity.source !== "system-detected" &&
                selectedIdentity?.config.profileId === effectiveIdentity.config.profileId));
    const selected = !selectedIdentity
        ? null
        : selectedMatchesEffective
            ? effective
            : await resolveGitHubIdentityFacts({ ...params, identity: selectedIdentity });
    return {
        agentId: params.agentId,
        selectedScope: params.selectedScope,
        selected: {
            scope: params.selectedScope,
            configured: selectedIdentity?.source !== "system-detected" && selectedIdentity !== undefined,
            identity: selected,
        },
        effective,
    };
}
async function resolveGitHubIdentityFacts(params) {
    const identity = params.identity;
    const managed = identity.source !== "system-detected";
    const localIdentityEnv = localIdentityEnvironmentForIdentity(identity);
    const nativeEnv = params.env ?? {};
    const probeEnv = managed
        ? { ...nativeEnv, GH_TOKEN: undefined, GITHUB_TOKEN: undefined, ...localIdentityEnv }
        : nativeEnv;
    const profileAvailable = !managed || (await isPrivateManagedGitHubProfile(identity.profileDir));
    const workspaceDir = resolveAgentWorkspaceDir(params.config, params.agentId);
    const [probe, author] = await Promise.all([
        profileAvailable ? probeAccount(probeEnv) : undefined,
        readGitAuthor(probeEnv, workspaceDir),
    ]);
    const account = probe?.account ?? null;
    const credentialState = account
        ? "available"
        : probe && isRateLimitedProbe(probe.result)
            ? "rate_limited"
            : probe && isInvalidCredentialProbe(probe.result)
                ? managed
                    ? "configured_unavailable"
                    : "unavailable"
                : probe
                    ? "unverified"
                    : managed
                        ? "configured_unavailable"
                        : "unavailable";
    const oauth = managed && identity.config.kind === "oauth"
        ? inspectGitHubOAuthRecord(identity.config.profileId)
        : { state: "missing" };
    const oauthRecord = oauth.state === "valid" ? oauth.record : undefined;
    const refreshState = !managed || identity.config.kind !== "oauth"
        ? "not_applicable"
        : oauth.state !== "valid"
            ? "unavailable"
            : oauth.record.pendingRefresh
                ? "refreshing"
                : (oauth.record.refreshFailure ??
                    (oauth.record.refreshExpiresAtMs <= Date.now() ? "expired" : "available"));
    return {
        source: identity.source,
        credentialKind: !managed
            ? "native"
            : identity.config.kind === "oauth"
                ? "managed-oauth"
                : "managed-pat",
        credentialState,
        account: account ? { login: account.login } : null,
        gitAuthor: author,
        evidence: account
            ? "github-api"
            : probe && isRateLimitedProbe(probe.result)
                ? "rate-limited"
                : probe
                    ? "unverified"
                    : "none",
        accessExpiresAtMs: oauthRecord?.accessExpiresAtMs ?? null,
        refreshState,
        oauthScopes: [...(oauthRecord?.scopes ?? [])],
        repositoryGrants: "unknown",
    };
}
/** Confirms the current config still selects the prepared publication profile. */
export function matchesPreparedGitHubPublicationIdentity(params) {
    const current = resolveGitHubToolIdentity(params);
    return (current.source === params.identity.source &&
        (current.source === "system-detected" || current.config.profileId === params.identity.profileId));
}
/** Resolves a Gateway-owned publication identity without exposing its child environment. */
export async function prepareGitHubPublicationIdentity(params) {
    const identity = resolveGitHubToolIdentity(params);
    const managed = identity.source !== "system-detected";
    if (managed && !(await isPrivateManagedGitHubProfile(identity.profileDir))) {
        throw new Error("The configured GitHub identity profile is unavailable.");
    }
    const hostEnv = params.env ?? process.env;
    const prepared = prepareGitHubToolEnvironment({
        config: params.config,
        sourceConfig: params.sourceConfig,
        agentId: params.agentId,
        env: hostEnv,
    });
    const directScrubEnv = Object.fromEntries(Object.keys(prepared.credentialScrubEnv).map((name) => [name, undefined]));
    const env = {
        ...hostEnv,
        ...directScrubEnv,
        ...prepared.localIdentityEnv,
        // Direct gh calls must not see empty token variables: gh treats them as
        // authoritative and will not fall through to a native or managed profile.
        ...(managed ? { GH_TOKEN: undefined, GITHUB_TOKEN: undefined } : {}),
        GH_PROMPT_DISABLED: "1",
    };
    const probe = await probeAccount(env);
    if (!probe.account) {
        throw new Error("The effective GitHub identity could not be verified.");
    }
    return Object.freeze({
        source: identity.source,
        ...(managed ? { profileId: identity.config.profileId } : {}),
        account: probe.account,
        env,
    });
}
export async function removeManagedGitHubProfile(profileDir) {
    await fs.rm(profileDir, { recursive: true, force: true });
}
async function makePrivateTree(root) {
    await fs.chmod(root, 0o700);
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
        const child = path.join(root, entry.name);
        if (entry.isDirectory()) {
            await makePrivateTree(child);
        }
        else if (entry.isFile()) {
            await fs.chmod(child, 0o600);
        }
        else {
            throw new Error("Managed GitHub profile contains an unsupported filesystem entry.");
        }
    }
}
function normalizeManagedGitHubToken(token) {
    const normalized = token.trim();
    if (!normalized || /[\r\n]/u.test(normalized)) {
        throw new Error("Managed GitHub credential must be one non-empty line.");
    }
    return normalized;
}
async function stageManagedGitHubProfile(parent, token) {
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    await fs.chmod(parent, 0o700);
    const stagingRoot = await fs.mkdtemp(path.join(parent, ".github-profile.staging-"));
    const stagedProfile = path.join(stagingRoot, "profile");
    try {
        await fs.mkdir(stagedProfile, { mode: 0o700 });
        const stagedEnv = {
            GH_CONFIG_DIR: stagedProfile,
            GH_TOKEN: undefined,
            GITHUB_TOKEN: undefined,
        };
        const login = await runIdentityCommand(["gh", "auth", "login", "--hostname", GITHUB_HOST, "--with-token", "--insecure-storage"], stagedEnv, `${normalizeManagedGitHubToken(token)}\n`);
        if (login.code !== 0) {
            throw new Error("GitHub CLI rejected the managed credential.");
        }
        const verified = await probeAccount(stagedEnv);
        if (!verified.account) {
            throw new Error("GitHub CLI could not verify the managed credential.");
        }
        await makePrivateTree(stagedProfile);
        return { account: verified.account, stagedProfile, stagingRoot };
    }
    catch (error) {
        await fs.rm(stagingRoot, { recursive: true, force: true });
        throw error;
    }
}
/** Verifies a rotated token, then atomically replaces credentials in one stable profile. */
export async function refreshManagedGitHubProfile(params) {
    if (!(await isPrivateManagedGitHubProfile(params.profileDir))) {
        throw new Error("The configured GitHub identity profile is unavailable.");
    }
    const staged = await stageManagedGitHubProfile(path.dirname(params.profileDir), params.token);
    const targetHosts = path.join(params.profileDir, "hosts.yml");
    const replacementHosts = path.join(params.profileDir, `.hosts.yml.refresh-${randomBytes(16).toString("hex")}`);
    try {
        if (staged.account.accountId !== params.expectedAccountId) {
            throw new GitHubAccountMismatchError("GitHub OAuth refresh returned a different account.");
        }
        const targetStat = await fs.lstat(targetHosts);
        if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
            throw new Error("The configured GitHub identity profile is unavailable.");
        }
        await fs.copyFile(path.join(staged.stagedProfile, "hosts.yml"), replacementHosts);
        await fs.chmod(replacementHosts, 0o600);
        await fs.rename(replacementHosts, targetHosts);
        return staged.account;
    }
    finally {
        await fs.rm(replacementHosts, { force: true });
        await fs.rm(staged.stagingRoot, { recursive: true, force: true });
    }
}
/** Publishes a new inactive profile and switches config without retiring in-use generations. */
export async function installManagedGitHubProfile(params) {
    const parent = path.dirname(params.profileDir);
    const staged = await stageManagedGitHubProfile(parent, params.token);
    let published = false;
    let committed = false;
    try {
        await fs.rename(staged.stagedProfile, params.profileDir);
        published = true;
        await params.commitConfig(staged.account);
        committed = true;
        return staged.account;
    }
    finally {
        if (published && !committed && !params.retainProfileOnCommitFailure) {
            await fs.rm(params.profileDir, { recursive: true, force: true });
        }
        await fs.rm(staged.stagingRoot, { recursive: true, force: true });
    }
}
