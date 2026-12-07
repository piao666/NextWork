import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// A model can hand-author a delivery line (legacy `MEDIA:` directive or a local
// markdown link) for a file it never wrote. Delivery then drops the missing
// attachment or ships a dead link, so the turn ends with a file the user cannot
// open. Detect that before the run is accepted and let the model repair it.
const MEDIA_DIRECTIVE_RE = /(?:^|\n)\s*MEDIA:\s*`?([^\n`]+)`?[ \t]*(?=\n|$)/gi;
const LOCAL_MARKDOWN_LINK_RE = /\]\(\s*(file:\/\/[^)\s]+)\s*\)/g;
const WINDOWS_ABSOLUTE_PATH_RE = /^[a-zA-Z]:[\\/]/;

/** Resolves a `file://` href to a host path; the raw href stays when it cannot. */
function resolveFileUrlHref(raw: string): string {
  try {
    return fileURLToPath(raw);
  } catch {
    // A href this host cannot map to a path (other-platform or malformed) names
    // no file here. Keep it so the reply is still repaired instead of shipping
    // a link that can only fail.
    return raw;
  }
}

function isLocalFileReference(value: string | undefined): value is string {
  return Boolean(
    value &&
    (value.startsWith("file://") ||
      value.startsWith("/") ||
      value.startsWith("~/") ||
      WINDOWS_ABSOLUTE_PATH_RE.test(value)),
  );
}

/**
 * Host-local files the final reply hands to the user, as paths or unmappable
 * `file://` hrefs. A mappable `file://` link becomes the same string as its
 * plain `MEDIA:` twin so both delivery forms collapse into one reference.
 */
export function collectReplyLocalFileReferences(text: string): string[] {
  const directivePaths = [...text.matchAll(MEDIA_DIRECTIVE_RE)].map((match) => match[1]?.trim());
  const linkPaths = [...text.matchAll(LOCAL_MARKDOWN_LINK_RE)].map((match) =>
    resolveFileUrlHref(match[1] ?? ""),
  );
  return [...new Set([...directivePaths, ...linkPaths].filter(isLocalFileReference))];
}

/**
 * References that do not resolve to an existing regular file. A reference whose
 * check could not run at all counts as missing: the user still cannot open it.
 */
export async function findMissingReplyLocalFiles(references: readonly string[]): Promise<string[]> {
  const checks = await Promise.allSettled(
    references.map(async (reference) => (await stat(reference)).isFile()),
  );
  const isDeliverable = (index: number): boolean => {
    const check = checks[index];
    return check?.status === "fulfilled" && check.value;
  };
  return references.filter((_, index) => !isDeliverable(index));
}
