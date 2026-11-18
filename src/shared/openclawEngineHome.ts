/**
 * Layout constants for the engine home directory under the app's userData.
 *
 * These live under `src/shared/` on purpose: the scheduled-task payload
 * normalization (`src/scheduledTask/cronJobService.ts`) has to run in code that
 * stays free of Electron imports, and the legacy workspace-path matcher needs
 * the same generation name. Spelling "which home is current" out in several
 * places is exactly how the 6.1 → 8.1 split produced a round of stale
 * absolute paths (2026-10-09: the daily log cron kept writing into
 * `openclaw/state/workspace-main/memory/` while the weekly report cron read
 * `openclaw-8.1/...` — see `src/main/libs/legacyWorkingDirectoriesMigration.ts`).
 */
import path from 'node:path';

/** Directory name of the current (8.1-era) engine home: `<userData>/openclaw-8.1`. */
export const OPENCLAW_ENGINE_HOME_DIRNAME = 'openclaw-8.1';

/**
 * Directory name of the 6.1-era engine home: `<userData>/openclaw`.
 *
 * Not a directory we ever create any more — it survives as a *legacy path
 * marker*: rows and config values written before the split still name it.
 */
export const LEGACY_OPENCLAW_ENGINE_HOME_DIRNAME = 'openclaw';

/**
 * Absolute engine home for this install. Mirrors openclawEngineManager's
 * resolution: NEXTWORK_OPENCLAW_BASE_DIR override (dev escape hatch; the dev
 * script points it at the same default) → `<userData>/openclaw-8.1`.
 *
 * Anything the model is told to read MUST live under THIS home: the runtime
 * redirects every session file-tool path under the legacy `<userData>/openclaw`
 * tree into this one (zz-openclaw-legacy-home-path-redirect), so a file that
 * only exists in the legacy tree 404s on read. 2026-11-16: the generated skill
 * catalog (INDEX.md) was written to AND advertised from the legacy tree — the
 * model's catalog read always failed and it fell back to shell-spelunking
 * sealed SKILL.md files (ciphertext garbage in context).
 */
export const getOpenClawEngineHomeDir = (userDataPath: string): string => {
  const override = process.env.NEXTWORK_OPENCLAW_BASE_DIR;
  return override ? path.resolve(override) : path.join(userDataPath, OPENCLAW_ENGINE_HOME_DIRNAME);
};
