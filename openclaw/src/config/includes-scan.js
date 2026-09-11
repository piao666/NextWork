// Scans included config files and resolves include graphs.
import fs from "node:fs";
import path from "node:path";
import { parseJsonWithJson5Fallback } from "../utils/parse-json-compat.js";
import { createConfigIncludeResolutionSession, INCLUDE_KEY, MAX_INCLUDE_DEPTH, readConfigIncludeFileWithGuards, } from "./includes.js";
import { resolveIncludeRoots } from "./paths.js";
// Include discovery walks nested config objects because include blocks may be embedded.
function listDirectIncludes(parsed) {
    const out = [];
    const visit = (value) => {
        if (!value) {
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) {
                visit(item);
            }
            return;
        }
        if (typeof value !== "object") {
            return;
        }
        const rec = value;
        const includeVal = rec[INCLUDE_KEY];
        if (typeof includeVal === "string") {
            out.push(includeVal);
        }
        else if (Array.isArray(includeVal)) {
            for (const item of includeVal) {
                if (typeof item === "string") {
                    out.push(item);
                }
            }
        }
        for (const v of Object.values(rec)) {
            visit(v);
        }
    };
    visit(parsed);
    return out;
}
/** Collects recursively referenced config include files without requiring a valid full config. */
export async function collectIncludePathsRecursive(params) {
    const includedPaths = new Set();
    // Canonical paths dedupe permission targets; lexical bases preserve relative
    // include contexts and may need revisiting when first reached too deeply.
    const walkedDepthByBase = new Map();
    const allowedRoots = params.allowedRoots ?? resolveIncludeRoots(params.env);
    const resolveInclude = createConfigIncludeResolutionSession(params.configPath, allowedRoots);
    const walk = (basePath, parsed, depth) => {
        if (depth >= MAX_INCLUDE_DEPTH) {
            return;
        }
        for (const includePath of listDirectIncludes(parsed)) {
            let openedBasePath;
            let nestedInclude;
            const resolver = {
                readFile: (candidate) => fs.readFileSync(candidate, "utf-8"),
                readFileWithGuards: (readParams) => {
                    return readConfigIncludeFileWithGuards({
                        ...readParams,
                        onResolvedPath: (resolvedIncludePath) => {
                            includedPaths.add(resolvedIncludePath);
                            const lexicalBasePath = path.normalize(readParams.resolvedPath);
                            const nextDepth = depth + 1;
                            const walkedDepth = walkedDepthByBase.get(lexicalBasePath);
                            if (walkedDepth !== undefined && walkedDepth <= nextDepth) {
                                return;
                            }
                            walkedDepthByBase.set(lexicalBasePath, nextDepth);
                            openedBasePath = lexicalBasePath;
                        },
                    });
                },
                parseJson: (raw) => {
                    const nestedParsed = parseJsonWithJson5Fallback(raw);
                    if (openedBasePath) {
                        nestedInclude = { basePath: openedBasePath, parsed: nestedParsed };
                    }
                    // The scanner owns nested traversal so one malformed sibling cannot
                    // hide later guarded files. The production resolver still owns each
                    // path, root, symlink, file-type, hardlink, and byte-limit decision.
                    return {};
                },
            };
            try {
                resolveInclude({ [INCLUDE_KEY]: includePath }, basePath, resolver);
            }
            catch {
                // Invalid includes are reported by config validation. Permission repair
                // only retains files that reached the production guarded-open boundary.
            }
            if (nestedInclude) {
                walk(nestedInclude.basePath, nestedInclude.parsed, depth + 1);
            }
        }
    };
    walk(params.configPath, params.parsed, 0);
    return [...includedPaths];
}
