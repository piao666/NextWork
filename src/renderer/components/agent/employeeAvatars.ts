import { FALLBACK_AGENT_AVATAR_FILENAME, PRESET_AVATAR_NAMES } from '../../utils/agentAvatar';

export const EMPLOYEE_AVATAR_PATHS = Array.from(
  { length: 11 },
  (_, index) => `employee-avatars/employee-${String(index + 1).padStart(2, '0')}.webp`,
);

const CIRCULAR_AVATAR_FILENAMES = [
  FALLBACK_AGENT_AVATAR_FILENAME,
  ...PRESET_AVATAR_NAMES.map(name => `${name}.webp`),
];

export function getEmployeeCardAvatarScale(src: string, assetBaseUrl: string): number {
  try {
    const imageUrl = new URL(src, assetBaseUrl);
    const isCircularPreset = CIRCULAR_AVATAR_FILENAMES.some(filename => {
      const presetUrl = new URL(filename, assetBaseUrl);
      return imageUrl.origin === presetUrl.origin && imageUrl.pathname === presetUrl.pathname;
    });
    return isCircularPreset ? 1.15 : 1;
  } catch {
    return 1;
  }
}
