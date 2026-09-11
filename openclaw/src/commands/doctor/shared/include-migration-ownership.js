import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { INCLUDE_KEY } from "../../../config/includes.js";
import { isPathInside } from "../../../infra/path-safety.js";
import { isRecord } from "../../../utils.js";
export function containsAuthoredInclude(value) {
    if (Array.isArray(value)) {
        return value.some(containsAuthoredInclude);
    }
    if (!isRecord(value)) {
        return false;
    }
    return Object.hasOwn(value, INCLUDE_KEY) || Object.values(value).some(containsAuthoredInclude);
}
/** Classify whether Doctor can safely persist a migration at one resolved config path. */
function classifyConfigPathMigrationOwnership(params) {
    const owners = (params.snapshot.includeProvenance ?? []).filter((entry) => entry.path.length <= params.configPath.length &&
        entry.path.every((segment, index) => segment === params.configPath[index]));
    if (owners.length === 0) {
        return { kind: "direct" };
    }
    const targetPaths = [
        ...new Set(owners.flatMap((owner) => owner.targetPaths ?? (owner.targetPath ? [owner.targetPath] : []))),
    ].toSorted();
    const owner = owners[0];
    const configDir = path.dirname(path.resolve(params.snapshot.path));
    if (owners.length === 1 &&
        owner?.path.length === 1 &&
        owner.path[0] === params.configPath[0] &&
        owner.kind === "single" &&
        !owner.hasSiblingOverrides &&
        owner.targetPath &&
        isPathInside(configDir, path.resolve(owner.targetPath))) {
        return { kind: "single-top-level-include", targetPath: owner.targetPath };
    }
    return { kind: "manual", targetPaths };
}
function readOtelProtocol(config) {
    const root = isRecord(config) ? config : null;
    const diagnostics = isRecord(root?.diagnostics) ? root.diagnostics : null;
    const otel = isRecord(diagnostics?.otel) ? diagnostics.otel : null;
    return otel?.protocol;
}
/** Classify ownership for the sole legacy migration that consults resolved config values. */
export function classifyOtelGrpcMigrationOwnership(params) {
    if (readOtelProtocol(params.resolvedConfig) !== "grpc") {
        return null;
    }
    const ownership = classifyConfigPathMigrationOwnership({
        snapshot: params.snapshot,
        configPath: ["diagnostics", "otel", "protocol"],
    });
    if (ownership.kind !== "direct") {
        return ownership;
    }
    return readOtelProtocol(params.authoredConfig) === "grpc" ? ownership : { kind: "resolved-only" };
}
export function isSingleTopLevelIncludeMigration(params) {
    if (!isRecord(params.parsed)) {
        return false;
    }
    const keys = new Set([...Object.keys(params.sourceConfig), ...Object.keys(params.candidate)]);
    const sourceConfig = params.sourceConfig;
    const candidate = params.candidate;
    const changed = [...keys].filter((key) => !isDeepStrictEqual(sourceConfig[key], candidate[key]));
    const changedKey = changed.length === 1 ? changed[0] : undefined;
    if (changedKey === undefined) {
        return false;
    }
    const authoredSection = params.parsed[changedKey];
    return (isRecord(authoredSection) &&
        Object.keys(authoredSection).length === 1 &&
        typeof authoredSection[INCLUDE_KEY] === "string");
}
