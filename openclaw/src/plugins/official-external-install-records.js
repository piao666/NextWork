import { parseClawHubPluginSpec } from "../infra/clawhub-spec.js";
import { parseRegistryNpmSpec } from "../infra/npm-registry-spec.js";
import { getOfficialExternalPluginCatalogEntry, getOfficialExternalPluginCatalogEntryForPackage, resolveOfficialExternalPluginId, resolveOfficialExternalPluginInstall, resolveOfficialExternalPluginLegacyIds, } from "./official-external-plugin-catalog.js";
function resolveNpmSpecPackageName(spec) {
    return spec ? parseRegistryNpmSpec(spec)?.name : undefined;
}
function resolveClawHubSpecPackageName(spec) {
    return spec ? parseClawHubPluginSpec(spec)?.name : undefined;
}
function resolveExactNpmPackageName(value) {
    const packageName = resolveNpmSpecPackageName(value);
    return packageName && value.trim() === packageName ? packageName : undefined;
}
function resolveUnanimousRecordedNpmPackageName(record) {
    if (record.source !== "npm") {
        return undefined;
    }
    const packageNames = [];
    const fields = [
        [record.spec, resolveNpmSpecPackageName],
        [record.resolvedName, resolveExactNpmPackageName],
        [record.resolvedSpec, resolveNpmSpecPackageName],
    ];
    for (const [value, resolvePackageName] of fields) {
        if (value === undefined) {
            continue;
        }
        const packageName = resolvePackageName(value);
        if (!packageName) {
            return undefined;
        }
        packageNames.push(packageName);
    }
    return packageNames.length > 0 && new Set(packageNames).size === 1 ? packageNames[0] : undefined;
}
function resolveOfficialPackageNames(params) {
    return [
        resolveClawHubSpecPackageName(params.clawhubSpec),
        resolveNpmSpecPackageName(params.npmSpec),
        params.entry.name,
    ].filter((value) => Boolean(value));
}
function resolveRecordedClawHubPackageNames(record) {
    // Source switches can leave legacy resolution fields in durable records. Treat every
    // populated identity as corroborating evidence so one conflicting field fails closed.
    const packageNames = [];
    if (record.clawhubPackage !== undefined) {
        const packageName = resolveExactNpmPackageName(record.clawhubPackage);
        if (!packageName) {
            return undefined;
        }
        packageNames.push(packageName);
    }
    if (record.spec !== undefined) {
        const packageName = resolveClawHubSpecPackageName(record.spec);
        if (!packageName) {
            return undefined;
        }
        packageNames.push(packageName);
    }
    if (record.resolvedSpec !== undefined) {
        const packageName = resolveClawHubSpecPackageName(record.resolvedSpec) ??
            resolveNpmSpecPackageName(record.resolvedSpec);
        if (!packageName) {
            return undefined;
        }
        packageNames.push(packageName);
    }
    if (record.resolvedName !== undefined) {
        const packageName = resolveExactNpmPackageName(record.resolvedName);
        if (!packageName) {
            return undefined;
        }
        packageNames.push(packageName);
    }
    return packageNames;
}
function isOfficialClawHubInstallRecord(record) {
    if (record.source !== "clawhub" || record.clawhubChannel !== "official") {
        return false;
    }
    return (record.clawhubUrl ?? "").trim().replace(/\/+$/, "") === "https://clawhub.ai";
}
/** Resolves one package identity from a current trusted official ClawHub install record. */
export function resolveTrustedOfficialClawHubPackageName(record) {
    if (record.source !== "clawhub" ||
        record.clawhubChannel !== "official" ||
        (record.clawhubUrl ?? "").trim().replace(/\/+$/, "") !== "https://clawhub.ai") {
        return undefined;
    }
    const packageNames = resolveRecordedClawHubPackageNames(record);
    if (!packageNames || packageNames.length === 0 || new Set(packageNames).size !== 1) {
        return undefined;
    }
    return packageNames[0];
}
function hasTrustedClawHubSourceAuthority(record, officialClawHubSpec) {
    const hasAuthorityMetadata = record.clawhubUrl !== undefined || record.clawhubChannel !== undefined;
    if (hasAuthorityMetadata) {
        return isOfficialClawHubInstallRecord(record);
    }
    // Older official installs persisted only their catalog-backed ClawHub spec.
    // Preserve that shipped shape, but do not let package-only records claim it.
    return Boolean(officialClawHubSpec &&
        record.spec &&
        resolveClawHubSpecPackageName(record.spec) ===
            resolveClawHubSpecPackageName(officialClawHubSpec));
}
/** Resolves exact package-bound official npm identity and any declared id migration. */
export function resolveTrustedSourceLinkedOfficialNpmInstall(params) {
    if (params.record.source !== "npm") {
        return undefined;
    }
    const canonicalEntry = getOfficialExternalPluginCatalogEntry(params.pluginId);
    if (canonicalEntry) {
        const officialSpec = resolveOfficialExternalPluginInstall(canonicalEntry)?.npmSpec;
        const packageName = resolveNpmSpecPackageName(officialSpec);
        const recordedPackageNames = [
            params.record.resolvedName,
            resolveNpmSpecPackageName(params.record.spec),
            resolveNpmSpecPackageName(params.record.resolvedSpec),
        ].filter((value) => Boolean(value));
        if (officialSpec && packageName && recordedPackageNames.includes(packageName)) {
            return {
                npmSpec: officialSpec,
                pluginId: params.pluginId,
            };
        }
    }
    // Replacing a legacy id is more sensitive than refreshing a canonical record:
    // every populated package identity must be valid and agree on the catalog package.
    const packageName = resolveUnanimousRecordedNpmPackageName(params.record);
    const entry = packageName
        ? getOfficialExternalPluginCatalogEntryForPackage(packageName)
        : undefined;
    if (!entry) {
        return undefined;
    }
    const officialSpec = resolveOfficialExternalPluginInstall(entry)?.npmSpec;
    const officialPackageName = resolveNpmSpecPackageName(officialSpec);
    const canonicalPluginId = resolveOfficialExternalPluginId(entry);
    if (!packageName ||
        !officialSpec ||
        officialPackageName !== packageName ||
        !canonicalPluginId ||
        params.pluginId === canonicalPluginId ||
        !resolveOfficialExternalPluginLegacyIds(entry).includes(params.pluginId)) {
        return undefined;
    }
    return {
        npmSpec: officialSpec,
        pluginId: canonicalPluginId,
        replacementPluginId: canonicalPluginId,
    };
}
/** Resolves the official npm spec when an install record matches the trusted catalog package. */
export function resolveTrustedSourceLinkedOfficialNpmSpec(params) {
    return resolveTrustedSourceLinkedOfficialNpmInstall(params)?.npmSpec;
}
export function hasOfficialNpmIdReplacement(params) {
    return (params.record !== undefined &&
        resolveTrustedSourceLinkedOfficialNpmInstall({
            pluginId: params.pluginId,
            record: params.record,
        })?.replacementPluginId !== undefined);
}
/** Resolves the official ClawHub spec when a trusted-source install record matches. */
export function resolveTrustedSourceLinkedOfficialClawHubSpec(params) {
    return resolveTrustedSourceLinkedOfficialClawHubInstall(params)?.clawhubSpec;
}
/** Resolves official ClawHub/npm specs linked to a trusted-source install record. */
export function resolveTrustedSourceLinkedOfficialClawHubInstall(params) {
    if (params.record.source !== "clawhub") {
        return undefined;
    }
    const entry = getOfficialExternalPluginCatalogEntry(params.pluginId);
    if (!entry) {
        return undefined;
    }
    const install = resolveOfficialExternalPluginInstall(entry);
    const officialClawHubSpec = install?.clawhubSpec;
    const officialNpmSpec = install?.npmSpec;
    if (!officialClawHubSpec && !officialNpmSpec) {
        return undefined;
    }
    const officialNames = resolveOfficialPackageNames({
        entry,
        npmSpec: officialNpmSpec,
        clawhubSpec: officialClawHubSpec,
    });
    if (officialNames.length === 0) {
        return undefined;
    }
    // resolvedSpec can survive a source switch, so it may corroborate but cannot establish
    // ClawHub provenance without either the requested spec or resolved package identity.
    if (params.record.clawhubPackage === undefined && params.record.spec === undefined) {
        return undefined;
    }
    const recordedPackageNames = resolveRecordedClawHubPackageNames(params.record);
    if (!hasTrustedClawHubSourceAuthority(params.record, officialClawHubSpec) ||
        !recordedPackageNames ||
        recordedPackageNames.length === 0 ||
        !recordedPackageNames.every((name) => officialNames.includes(name))) {
        return undefined;
    }
    return {
        ...(officialClawHubSpec ? { clawhubSpec: officialClawHubSpec } : {}),
        ...(officialNpmSpec ? { npmSpec: officialNpmSpec } : {}),
    };
}
