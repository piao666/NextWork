import path from 'path';

const LEGACY_WORKSPACE_PATH_RE = /(?:^|\/)(?:appdata\/roaming|library\/application support|\.config)\/(?:nextclaw|lobsterai)(?:\/(?:nextclaw|openclaw))?\/state\/(workspace-[^/]+\/.+)$/i;

/**
 * Maps historical app-data workspace paths to the active OpenClaw state dir.
 * Only old NextClaw/LobsterAI runtime layouts are eligible; user project paths
 * are deliberately left untouched.
 */
export function resolveLegacyOpenClawWorkspacePath(
  filePath: string,
  currentStateDir: string,
): string | null {
  const normalizedPath = filePath.trim().replace(/\\/g, '/');
  const match = normalizedPath.match(LEGACY_WORKSPACE_PATH_RE);
  if (!match?.[1]) return null;
  return path.join(currentStateDir, ...match[1].split('/'));
}
