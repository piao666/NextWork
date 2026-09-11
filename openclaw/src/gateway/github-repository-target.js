import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { readNonBlankString } from "@openclaw/normalization-core/string-coerce";
export function resolveGitHubForkParent(value) {
    if (!isRecord(value) || value.fork !== true || !isRecord(value.parent)) {
        return undefined;
    }
    const parentOwner = isRecord(value.parent.owner) ? value.parent.owner : undefined;
    const owner = readNonBlankString(parentOwner?.login)?.trim();
    const repo = readNonBlankString(value.parent.name)?.trim();
    return owner && repo ? { owner, repo } : undefined;
}
/** Projects GitHub's repository response into the canonical push/head/base relationship. */
export function resolveGitHubRepositoryTarget(value, push) {
    if (!isRecord(value)) {
        return undefined;
    }
    const defaultBranch = readNonBlankString(value.default_branch)?.trim();
    if (value.fork !== true) {
        return defaultBranch
            ? { fork: false, push, pullRequest: { ...push, defaultBranch } }
            : undefined;
    }
    const parent = resolveGitHubForkParent(value);
    const parentRecord = isRecord(value.parent) ? value.parent : undefined;
    const parentDefaultBranch = readNonBlankString(parentRecord?.default_branch)?.trim();
    return parent && parentDefaultBranch
        ? {
            fork: true,
            push,
            pullRequest: { ...parent, defaultBranch: parentDefaultBranch },
        }
        : undefined;
}
