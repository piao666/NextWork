import { app } from 'electron';
import fs from 'fs';
import path from 'path';

const SKILLS_DIR_NAME = 'SKILLs';

/**
 * Resolve the directory holding the skills this build ships with.
 *
 * Packaged: `Resources/SKILLs`, falling back to app.asar for older packages where the
 * skills were still bundled inside the asar. Development: the repository SKILLs
 * directory, probed from the app path plus a few `__dirname`-relative fallbacks.
 *
 * Lives in its own module because the gateway environment needs this root while the
 * engine is starting (see coworkUtil.appendSkillNodeLibsToEnv) — long before the skill
 * materialization finishes. SkillManager already imports coworkUtil, so hosting this
 * helper there would create a cycle.
 */
export function resolveBundledSkillsRoot(): string {
  if (app.isPackaged) {
    // In production, bundled SKILLs should be in Resources/SKILLs.
    const resourcesRoot = path.resolve(process.resourcesPath, SKILLS_DIR_NAME);
    if (fs.existsSync(resourcesRoot)) {
      return resourcesRoot;
    }

    // Fallback for older packages where SKILLs are inside app.asar.
    return path.resolve(app.getAppPath(), SKILLS_DIR_NAME);
  }

  const candidates = [
    path.resolve(app.getAppPath(), SKILLS_DIR_NAME),
    path.resolve(process.cwd(), SKILLS_DIR_NAME),
    path.resolve(__dirname, '..', SKILLS_DIR_NAME),
    path.resolve(__dirname, '..', '..', SKILLS_DIR_NAME),
    path.resolve(__dirname, '..', '..', '..', SKILLS_DIR_NAME),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}