import path from 'path';

import { LEGACY_OPENCLAW_ENGINE_HOME_DIRNAME } from '../../shared/openclawEngineHome';

/**
 * userData directory names this product has shipped under, across every
 * profile. A path below one of these is always app-owned storage — never a
 * user project directory — so re-pointing it at the active state dir cannot
 * destroy user intent. The list is deliberately spelled out rather than read
 * from `APP_NAME`: this module also has to recognize the directories of the
 * other profiles (a test build's values surviving into a prod build) and the
 * pre-NextWork names.
 */
const APP_DATA_DIR_ALIASES = [
  'NextClaw',
  'LobsterAI',
  'KoniKoni', 'KoniKoniTest', 'KoniKoniDev', 'KoniKoniDevProd', 'NextWork',
  'NextWorkTest',
  'NextWorkDev',
  'NextWorkDevProd',
];

const APP_DATA_ALIAS_PATTERN = APP_DATA_DIR_ALIASES
  .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

/**
 * `<app data>/<profile>/<engine home>/state/workspace-<name>[/…]`.
 *
 * Two shapes of the middle segment are accepted: the legacy doubled layout
 * (`<profile>/NextClaw/state/…`) and the engine home. The engine-home segment
 * carries an optional generation suffix so paths that are *already* correct
 * (`openclaw-8.1`) match too — callers decide what to do with the tail, and an
 * idempotent rewrite has to see its own output.
 *
 * Note what is NOT matched: the pre-adoption layout, where the workspace sat
 * directly under the app data dir with no `state/` segment. That shape belongs
 * to `migrateMainAgentWorkspace`, which moves files instead of re-pointing
 * paths, and conflating the two would make this matcher rewrite ordinary
 * user directories.
 */
const LEGACY_WORKSPACE_PATH_RE = new RegExp(
  '(?:^|[\\\\/])(?:appdata[\\\\/]roaming|library[\\\\/]application support|\\.config)'
  + `[\\\\/](?:${APP_DATA_ALIAS_PATTERN})`
  + `(?:[\\\\/](?:nextclaw|${LEGACY_OPENCLAW_ENGINE_HOME_DIRNAME})(?:-[^\\\\/]*)?)?`
  + '[\\\\/]state[\\\\/](workspace-[^\\\\/]+(?:[\\\\/].*)?)$',
  'i',
);

/**
 * Returns the `workspace-<name>[/…]` tail of an app-owned engine workspace
 * path, or null when the value names anything else — in particular a user
 * project path, which must stay untouched.
 *
 * Splitting the match from the mapping lets callers that only need "is this an
 * app workspace path, and which one?" (the working-directory migration) share
 * one definition of the pattern with callers that need a resolved path.
 */
export function extractLegacyOpenClawWorkspaceTail(value: string): string | null {
  const normalized = value.trim().replace(/\\/g, '/');
  const match = normalized.match(LEGACY_WORKSPACE_PATH_RE);
  return match?.[1] ?? null;
}

/**
 * Maps historical app-data workspace paths to the active OpenClaw state dir.
 * Only app-owned runtime layouts are eligible; user project paths are
 * deliberately left untouched.
 *
 * Used as the last resort when opening a delivered file: the engine moved the
 * workspace to a new home generation, but the path a model quoted back at the
 * user still names the old one.
 */
export function resolveLegacyOpenClawWorkspacePath(
  filePath: string,
  currentStateDir: string,
): string | null {
  const tail = extractLegacyOpenClawWorkspaceTail(filePath);
  if (!tail) return null;
  return path.join(currentStateDir, ...tail.split('/'));
}
