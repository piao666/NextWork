import { PROFILE_FILES, type ProfileFile } from './contracts';

export function getEmptyProfileFile(files: Record<ProfileFile, string>): ProfileFile | undefined {
  return PROFILE_FILES.find(file => !files[file].trim());
}
