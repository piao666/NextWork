/**
 * Runtime import helpers for lazy modules that may be loaded from file URLs or platform paths.
 * Windows paths need normalization before Node's ESM loader can import them safely.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toSafeImportPath } from "./import-specifier.js";

const GATEWAY_BUNDLE_BASENAME = "gateway-bundle.mjs";

/**
 * Resolves lazy runtime import parts against the caller's module URL or path.
 * Absolute normalized paths stay standalone; relative parts resolve against the normalized base.
 */
function resolveRuntimeImportSpecifier(baseUrl: string, parts: readonly string[]): string {
  const joined = parts.join("");
  const safeJoined = toSafeImportPath(joined);
  // Absolute Windows paths and UNC shares become standalone file URLs instead
  // of being resolved relative to the caller's module URL.
  if (safeJoined !== joined) {
    return safeJoined;
  }
  const safeBase = toSafeImportPath(baseUrl);
  if (joined.startsWith("./")) {
    try {
      if (path.basename(fileURLToPath(safeBase)) === GATEWAY_BUNDLE_BASENAME) {
        return new URL(`./dist/${joined.slice(2)}`, safeBase).href;
      }
    } catch {
      // Keep default URL resolution for non-file URLs and malformed bases.
    }
  }
  return new URL(joined, safeBase).href;
}

/**
 * Imports a lazy runtime module through the normalized runtime specifier.
 * The injectable importer keeps platform-specific specifier handling unit-testable.
 */
export async function importRuntimeModule<T>(
  baseUrl: string,
  parts: readonly string[],
  importModule: (specifier: string) => Promise<unknown> = (specifier) => import(specifier),
): Promise<T> {
  return (await importModule(resolveRuntimeImportSpecifier(baseUrl, parts))) as T;
}
