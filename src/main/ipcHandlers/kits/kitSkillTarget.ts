import fs from 'fs';
import path from 'path';

const MAX_TARGET_DIRECTORY_ATTEMPTS = 100;
const WINDOWS_RECREATE_ERROR_CODES = new Set(['EACCES', 'EBUSY', 'EPERM']);

export function normalizeKitSkillFolderName(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9_\-.]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'skill';
}

const getErrorCode = (error: unknown): string | undefined => (
  error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined
);

/**
 * Reserves a destination before copying. Windows can temporarily reject
 * recreating a directory that was just recursively deleted even though the
 * path no longer exists, so fall back to the next unused suffix in that case.
 */
export function createKitSkillTargetDirectory(
  skillsRoot: string,
  sourceFolderName: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const folderName = normalizeKitSkillFolderName(sourceFolderName);
  let firstError: unknown;

  for (let suffix = 0; suffix < MAX_TARGET_DIRECTORY_ATTEMPTS; suffix += 1) {
    const candidateName = suffix === 0 ? folderName : `${folderName}-${suffix}`;
    const targetDir = path.resolve(skillsRoot, candidateName);

    try {
      fs.mkdirSync(targetDir);
      return targetDir;
    } catch (error) {
      firstError ??= error;
      const code = getErrorCode(error);
      const canTryAnotherName = code === 'EEXIST'
        || (platform === 'win32' && code !== undefined && WINDOWS_RECREATE_ERROR_CODES.has(code));
      if (!canTryAnotherName) {
        throw error;
      }
    }
  }

  throw firstError instanceof Error
    ? firstError
    : new Error(`Unable to create a target directory for kit skill "${folderName}"`);
}
