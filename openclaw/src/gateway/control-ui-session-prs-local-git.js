import { pruneMapToMaxSize } from "../infra/map-size.js";
import { gitOutput, } from "./control-ui-session-prs-landing.js";
import { parseGitHubRemoteUrl } from "./github-remote.js";
const LOCAL_GIT_CACHE_MS = 75000;
const LOCAL_GIT_CACHE_LIMIT = 100;
function createLocalGitCache() {
    const entries = new Map();
    return (key, refresh, load) => {
        const cached = entries.get(key);
        if (!refresh && cached && cached.expiresAt > Date.now()) {
            entries.delete(key);
            entries.set(key, cached);
            return cached.promise;
        }
        const entry = { expiresAt: Date.now() + LOCAL_GIT_CACHE_MS, promise: load() };
        entries.delete(key);
        entries.set(key, entry);
        pruneMapToMaxSize(entries, LOCAL_GIT_CACHE_LIMIT);
        return entry.promise;
    };
}
// Outlive the 60-second subscription poll so unchanged rows do not respawn
// Git every cycle; explicit structural refreshes still bypass both caches.
const cachedGitContext = createLocalGitCache();
const cachedBranchFacts = createLocalGitCache();
export function resolveCachedGitContext(root, deps, refresh = false) {
    return cachedGitContext(root, refresh, async () => {
        const output = deps.gitOutput ?? gitOutput;
        const branch = await output(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
        if (!branch || branch === "HEAD") {
            return null;
        }
        const remoteUrl = await output(root, ["remote", "get-url", "origin"]);
        const remote = remoteUrl ? parseGitHubRemoteUrl(remoteUrl) : null;
        if (!remote) {
            return null;
        }
        const defaultRef = await output(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
        const defaultBranch = defaultRef?.replace(/^origin\//, "");
        if (defaultBranch === branch) {
            return null;
        }
        return { ...remote, branch, root, ...(defaultBranch ? { defaultBranch } : {}) };
    });
}
export function resolveCachedSessionBranchFacts(context, mergedHeads, load, refresh = false) {
    const landingKey = JSON.stringify([context.defaultBranch ?? null, mergedHeads]);
    return cachedBranchFacts(`${context.root}\0${context.branch}\0${landingKey}`, refresh, load);
}
