// Local package and development-manifest reader for Claws.
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { isScalar, parseDocument, visit } from "yaml";
import { MAX_WORKSPACE_BOOTSTRAP_FILE_BYTES } from "../agents/workspace-bootstrap-read.js";
import { assertNoSymlinkParents } from "../infra/fs-safe-advanced.js";
import { FsSafeError, root as fsSafeRoot } from "../infra/fs-safe.js";
import { readClawOpenClawProfile } from "./openclaw-profile.js";
import { isCanonicalClawHubPackageName, isExactSemVer } from "./schema-portability.js";
import { clawManifestWorkspaceConflictsWithPath, parseClawManifest } from "./schema.js";
import { MAX_CLAW_MANIFEST_BYTES, MAX_MANAGED_FILE_BYTES, MAX_MANAGED_WORKSPACE_BYTES, } from "./source-limits.js";
const CLAW_MARKDOWN_FILENAME = "CLAW.md";
const MAX_CLAW_PACKAGE_JSON_BYTES = 256 * 1024;
async function readBoundedFile(path, maxBytes) {
    const fileRoot = await fsSafeRoot(dirname(path));
    const read = await fileRoot.read(basename(path), {
        hardlinks: "reject",
        maxBytes,
        nonBlockingRead: true,
        symlinks: "reject",
    });
    return read.buffer;
}
function fileDiagnostic(code, message, path = "$") {
    return { level: "error", code, phase: "parse", path, message };
}
function isContained(root, candidate) {
    const child = relative(root, candidate);
    return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}
function updateSnapshotHash(hash, label, bytes) {
    hash.update(`${Buffer.byteLength(label, "utf8")}:${label}:${bytes.byteLength}:`, "utf8");
    hash.update(bytes);
}
function workspaceSourceDiagnostic(error, sourcePath) {
    if (error instanceof FsSafeError && error.code === "too-large") {
        return fileDiagnostic("workspace_source_too_large", `Workspace source ${JSON.stringify(sourcePath)} exceeds ${MAX_MANAGED_FILE_BYTES} bytes.`, "$.workspace");
    }
    if ((error instanceof FsSafeError &&
        (error.code === "symlink" || error.code === "hardlink" || error.code === "path-mismatch")) ||
        (error instanceof Error && error.message.includes("symlinked directory"))) {
        return fileDiagnostic("workspace_source_unsafe", `Workspace source ${JSON.stringify(sourcePath)} must be a regular, non-symlinked, non-hardlinked file.`, "$.workspace");
    }
    return fileDiagnostic("workspace_source_invalid", `Workspace source ${JSON.stringify(sourcePath)} must resolve inside the Claw source.`, "$.workspace");
}
async function buildDevelopmentSnapshot(params) {
    const hash = createHash("sha256");
    let byteLength = 0;
    const add = (label, bytes) => {
        updateSnapshotHash(hash, label, bytes);
        byteLength += bytes.byteLength;
    };
    const snapshotFile = (bytes) => ({
        byteLength: bytes.byteLength,
        digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    });
    const manifest = snapshotFile(params.manifestRaw);
    const openClawProfile = params.openClawProfile
        ? {
            sourcePath: params.openClawProfile.path.replaceAll("\\", "/"),
            ...snapshotFile(params.openClawProfile.raw),
        }
        : undefined;
    add("canonical-source", Buffer.from(params.source.manifestPath, "utf8"));
    add("manifest", params.manifestRaw);
    if (params.openClawProfile) {
        add(`profile:${params.openClawProfile.path.replaceAll("\\", "/")}`, params.openClawProfile.raw);
    }
    if (params.source.kind === "package") {
        const packageJson = params.source.packageJsonRaw;
        if (!packageJson) {
            return {
                ok: false,
                diagnostics: [fileDiagnostic("package_read_failed", "Could not snapshot package.json.")],
            };
        }
        add("package.json", packageJson);
    }
    const sourceRoot = await fsSafeRoot(params.source.packageRoot);
    let packageBootstrap;
    if (await sourceRoot.exists("BOOTSTRAP.md")) {
        try {
            const read = await sourceRoot.read("BOOTSTRAP.md", {
                hardlinks: "reject",
                maxBytes: MAX_WORKSPACE_BOOTSTRAP_FILE_BYTES,
                nonBlockingRead: true,
                symlinks: "reject",
            });
            const text = new TextDecoder("utf-8", { fatal: true }).decode(read.buffer);
            if (text.trim().length === 0) {
                return {
                    ok: false,
                    diagnostics: [
                        fileDiagnostic("package_bootstrap_empty", "Package-root BOOTSTRAP.md must contain first-run instructions.", "$.bootstrap"),
                    ],
                };
            }
            const digest = `sha256:${createHash("sha256").update(read.buffer).digest("hex")}`;
            add("bootstrap:BOOTSTRAP.md", read.buffer);
            packageBootstrap = {
                sourcePath: "BOOTSTRAP.md",
                realPath: read.realPath,
                byteLength: read.buffer.byteLength,
                digest,
            };
        }
        catch (error) {
            const tooLarge = error instanceof FsSafeError && error.code === "too-large";
            return {
                ok: false,
                diagnostics: [
                    fileDiagnostic(tooLarge ? "package_bootstrap_too_large" : "package_bootstrap_invalid", tooLarge
                        ? `Package-root BOOTSTRAP.md exceeds ${MAX_WORKSPACE_BOOTSTRAP_FILE_BYTES} bytes.`
                        : `Package-root BOOTSTRAP.md must be a safe UTF-8 regular file: ${error.message}`, "$.bootstrap"),
                ],
            };
        }
    }
    const declaredSources = [
        ...Object.values(params.manifest.workspace.bootstrapFiles)
            .filter((entry) => entry !== undefined)
            .map((entry) => entry.source),
        ...params.manifest.workspace.files.map((entry) => entry.source),
    ].toSorted((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
    const openedSources = [];
    const workspaceSources = [];
    try {
        let workspaceByteLength = 0;
        for (const sourcePath of declaredSources) {
            try {
                await assertNoSymlinkParents({
                    rootDir: params.source.packageRoot,
                    targetPath: resolve(params.source.packageRoot, sourcePath),
                    allowMissing: false,
                    messagePrefix: "Workspace source",
                });
                const opened = await sourceRoot.open(sourcePath, {
                    hardlinks: "reject",
                    symlinks: "reject",
                });
                if (opened.stat.size > MAX_MANAGED_FILE_BYTES) {
                    await opened[Symbol.asyncDispose]();
                    throw new FsSafeError("too-large", `file exceeds limit of ${MAX_MANAGED_FILE_BYTES} bytes (got ${opened.stat.size})`);
                }
                workspaceByteLength += opened.stat.size;
                openedSources.push({ sourcePath, opened });
            }
            catch (error) {
                return { ok: false, diagnostics: [workspaceSourceDiagnostic(error, sourcePath)] };
            }
        }
        if (workspaceByteLength > MAX_MANAGED_WORKSPACE_BYTES) {
            return {
                ok: false,
                diagnostics: [
                    fileDiagnostic("workspace_sources_too_large", `Workspace sources exceed ${MAX_MANAGED_WORKSPACE_BYTES} aggregate bytes.`, "$.workspace"),
                ],
            };
        }
        let readWorkspaceByteLength = 0;
        for (const { sourcePath, opened } of openedSources) {
            const bytes = await opened.handle.readFile();
            if (bytes.byteLength > MAX_MANAGED_FILE_BYTES) {
                return {
                    ok: false,
                    diagnostics: [
                        workspaceSourceDiagnostic(new FsSafeError("too-large", "workspace source grew while reading"), sourcePath),
                    ],
                };
            }
            readWorkspaceByteLength += bytes.byteLength;
            if (readWorkspaceByteLength > MAX_MANAGED_WORKSPACE_BYTES) {
                return {
                    ok: false,
                    diagnostics: [
                        fileDiagnostic("workspace_sources_too_large", `Workspace sources exceed ${MAX_MANAGED_WORKSPACE_BYTES} aggregate bytes.`, "$.workspace"),
                    ],
                };
            }
            const normalizedSourcePath = sourcePath.replaceAll("\\", "/");
            const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
            add(`workspace:${sourcePath.replaceAll("\\", "/")}`, bytes);
            workspaceSources.push({
                sourcePath: normalizedSourcePath,
                realPath: opened.realPath,
                byteLength: bytes.byteLength,
                digest,
            });
        }
    }
    finally {
        await Promise.all(openedSources.map(({ opened }) => opened[Symbol.asyncDispose]()));
    }
    return {
        ok: true,
        integrity: `sha256:${hash.digest("hex")}`,
        byteLength,
        manifest,
        ...(openClawProfile ? { openClawProfile } : {}),
        workspaceSources,
        ...(packageBootstrap ? { packageBootstrap } : {}),
    };
}
function parsePackageJson(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    const record = value;
    const openclaw = record.openclaw;
    if (!openclaw || typeof openclaw !== "object" || Array.isArray(openclaw)) {
        return undefined;
    }
    const claw = openclaw.claw;
    if (typeof record.name !== "string" ||
        !isCanonicalClawHubPackageName(record.name) ||
        typeof record.version !== "string" ||
        !isExactSemVer(record.version) ||
        typeof claw !== "string" ||
        claw.trim() === "") {
        return undefined;
    }
    return { name: record.name, version: record.version, openclaw: { claw } };
}
async function readJson(path, code, maxBytes) {
    let raw;
    try {
        raw = await readBoundedFile(path, maxBytes);
    }
    catch (error) {
        const tooLarge = error instanceof RangeError || (error instanceof FsSafeError && error.code === "too-large");
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic(tooLarge ? `${code}_too_large` : code, tooLarge
                    ? `${path} exceeds ${maxBytes} bytes.`
                    : `Could not read ${path}: ${error.message}`),
            ],
        };
    }
    try {
        return { ok: true, raw, value: JSON.parse(raw.toString("utf8")) };
    }
    catch (error) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("invalid_json", `Could not parse ${path}: ${error.message}`),
            ],
        };
    }
}
export function parseClawMarkdown(raw, path) {
    const markdown = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
        ? raw.subarray(3)
        : raw;
    const byteText = markdown.toString("latin1");
    const match = byteText.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!match) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("missing_claw_frontmatter", `${path} must start with a YAML frontmatter block delimited by --- lines.`),
            ],
        };
    }
    const frontmatterBytes = Buffer.from(match[1] ?? "", "latin1");
    const body = markdown.subarray(match[0].length);
    let frontmatter;
    try {
        frontmatter = new TextDecoder("utf-8", { fatal: true }).decode(frontmatterBytes);
        new TextDecoder("utf-8", { fatal: true }).decode(body);
    }
    catch {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("invalid_claw_markdown_utf8", `${path} must contain valid UTF-8.`),
            ],
        };
    }
    const document = parseDocument(frontmatter, { prettyErrors: false, uniqueKeys: true });
    if (document.errors.length > 0) {
        return {
            ok: false,
            diagnostics: document.errors.map((error) => fileDiagnostic("invalid_claw_frontmatter", `Could not parse ${path}: ${error.message}`)),
        };
    }
    let unsupportedFeature;
    visit(document, {
        Alias() {
            unsupportedFeature ??= "aliases";
        },
        Node(_key, node) {
            if (node.anchor) {
                unsupportedFeature ??= "anchors";
            }
            else if (node.tag) {
                unsupportedFeature ??= "explicit tags";
            }
        },
        Pair(_key, pair) {
            if (isScalar(pair.key) && pair.key.value === "<<") {
                unsupportedFeature ??= "merge keys";
            }
        },
    });
    if (unsupportedFeature) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("unsupported_claw_yaml_feature", `${path} uses ${unsupportedFeature}; CLAW.md frontmatter must map directly to JSON data.`),
            ],
        };
    }
    try {
        return { ok: true, value: document.toJSON(), body };
    }
    catch (error) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("invalid_claw_frontmatter", `Could not parse ${path}: ${error.message}`),
            ],
        };
    }
}
function parseClawManifestDocument(raw, path) {
    if (basename(path).toLowerCase() === CLAW_MARKDOWN_FILENAME.toLowerCase()) {
        return parseClawMarkdown(raw, path);
    }
    try {
        return { ok: true, value: JSON.parse(raw.toString("utf8")) };
    }
    catch (error) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("invalid_json", `Could not parse ${path}: ${error.message}`),
            ],
        };
    }
}
async function readClawDocument(path, code, manifestFormatPath = path) {
    let raw;
    try {
        raw = await readBoundedFile(path, MAX_CLAW_MANIFEST_BYTES);
    }
    catch (error) {
        const tooLarge = error instanceof RangeError || (error instanceof FsSafeError && error.code === "too-large");
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic(tooLarge ? `${code}_too_large` : code, tooLarge
                    ? `${path} exceeds ${MAX_CLAW_MANIFEST_BYTES} bytes.`
                    : `Could not read ${path}: ${error.message}`),
            ],
        };
    }
    const parsed = parseClawManifestDocument(raw, manifestFormatPath);
    return parsed.ok ? { ...parsed, raw } : parsed;
}
async function resolvePackageSource(packageRoot) {
    const packageRootReal = await realpath(packageRoot).catch(() => undefined);
    if (!packageRootReal) {
        return {
            ok: false,
            diagnostics: [fileDiagnostic("package_read_failed", `Could not resolve ${packageRoot}.`)],
        };
    }
    const packageJsonPath = resolve(packageRootReal, "package.json");
    const packageJsonResult = await readJson(packageJsonPath, "package_read_failed", MAX_CLAW_PACKAGE_JSON_BYTES);
    if (!packageJsonResult.ok) {
        return packageJsonResult;
    }
    const packageJson = parsePackageJson(packageJsonResult.value);
    if (!packageJson) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("invalid_package_metadata", "package.json must declare non-empty name, version, and openclaw.claw fields."),
            ],
        };
    }
    if (isAbsolute(packageJson.openclaw.claw)) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("manifest_escapes_package", "openclaw.claw must be package-relative."),
            ],
        };
    }
    const declaredManifestPath = resolve(packageRootReal, packageJson.openclaw.claw);
    const manifestPath = await realpath(declaredManifestPath).catch(() => undefined);
    if (!manifestPath || !isContained(packageRootReal, manifestPath)) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("manifest_escapes_package", "The declared Claw manifest must resolve inside its package root."),
            ],
        };
    }
    return {
        ok: true,
        source: {
            kind: "package",
            name: packageJson.name,
            version: packageJson.version,
            packageRoot: packageRootReal,
            manifestPath,
            packageJsonRaw: packageJsonResult.raw,
            manifestFormatPath: declaredManifestPath,
        },
    };
}
async function resolveSource(path) {
    const inputPath = resolve(path);
    const inputStat = await stat(inputPath).catch(() => undefined);
    if (!inputStat) {
        return {
            ok: false,
            diagnostics: [fileDiagnostic("read_failed", `Could not resolve Claw source ${inputPath}.`)],
        };
    }
    if (inputStat.isDirectory()) {
        return resolvePackageSource(inputPath);
    }
    if (!inputStat.isFile()) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("unsupported_source", "Claw source must be a file or directory."),
            ],
        };
    }
    const manifestPath = await realpath(inputPath);
    const packageRoot = await realpath(dirname(manifestPath));
    return {
        ok: true,
        source: {
            kind: "development",
            name: `local:${basename(manifestPath).replace(/\.json$/i, "")}`,
            version: "0.0.0-development",
            packageRoot,
            manifestPath,
            manifestFormatPath: inputPath,
        },
    };
}
export async function readClawManifestFile(path, options = {}) {
    const sourceResult = await resolveSource(path);
    if (!sourceResult.ok) {
        return sourceResult;
    }
    const manifestResult = await readClawDocument(sourceResult.source.manifestPath, "read_failed", sourceResult.source.manifestFormatPath);
    if (!manifestResult.ok) {
        return manifestResult;
    }
    const parsed = parseClawManifest(manifestResult.value);
    if (!parsed.ok) {
        return parsed;
    }
    const hasMarkdownBody = manifestResult.body !== undefined && manifestResult.body.toString("utf8").trim().length > 0;
    if (hasMarkdownBody && clawManifestWorkspaceConflictsWithPath(parsed.manifest, "SOUL.md")) {
        return {
            ok: false,
            diagnostics: [
                fileDiagnostic("claw_body_soul_conflict", "CLAW.md body content and an explicit SOUL.md workspace declaration cannot both be present.", "$.workspace"),
            ],
        };
    }
    const allowLegacyDynamicToolProfile = options.allowLegacyDynamicToolProfile === true ||
        (options.authorizeLegacyDynamicToolProfile
            ? await options.authorizeLegacyDynamicToolProfile({
                manifest: parsed.manifest,
                source: {
                    kind: sourceResult.source.kind,
                    name: sourceResult.source.name,
                    version: sourceResult.source.version,
                    packageRoot: sourceResult.source.packageRoot,
                    manifestPath: sourceResult.source.manifestPath,
                },
            })
            : false);
    const profile = await readClawOpenClawProfile({
        packageRoot: sourceResult.source.packageRoot,
        metadata: parsed.manifest.metadata,
        ...(allowLegacyDynamicToolProfile ? { allowLegacyDynamicToolProfile: true } : {}),
    });
    if (!profile.ok) {
        return profile;
    }
    const snapshot = await buildDevelopmentSnapshot({
        source: sourceResult.source,
        manifest: parsed.manifest,
        manifestRaw: manifestResult.raw,
        ...(profile.raw && profile.path
            ? { openClawProfile: { path: profile.path, raw: profile.raw } }
            : {}),
    });
    if (!snapshot.ok) {
        return snapshot;
    }
    const resolvedSource = sourceResult.source;
    const source = {
        kind: resolvedSource.kind,
        name: resolvedSource.name,
        version: resolvedSource.version,
        packageRoot: resolvedSource.packageRoot,
        manifestPath: resolvedSource.manifestPath,
        integrityKind: "development-snapshot",
        integrity: snapshot.integrity,
        byteLength: snapshot.byteLength,
    };
    return {
        ok: true,
        manifest: parsed.manifest,
        ...(hasMarkdownBody ? { clawMarkdownBody: manifestResult.body } : {}),
        ...(snapshot.packageBootstrap ? { packageBootstrap: snapshot.packageBootstrap } : {}),
        ...(profile.profile ? { openClawProfile: profile.profile } : {}),
        ...(profile.legacyProfile ? { legacyOpenClawProfile: profile.legacyProfile } : {}),
        source,
        snapshot: {
            manifest: snapshot.manifest,
            ...(snapshot.openClawProfile ? { openClawProfile: snapshot.openClawProfile } : {}),
            workspaceSources: snapshot.workspaceSources,
            ...(snapshot.packageBootstrap ? { packageBootstrap: snapshot.packageBootstrap } : {}),
        },
        diagnostics: [...parsed.diagnostics, ...(profile.diagnostics ?? [])],
    };
}
