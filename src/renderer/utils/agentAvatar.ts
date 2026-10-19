const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'];
const DESIGNED_AGENT_AVATAR_PREFIX = 'agent-avatar';

export const PRESET_AVATAR_NAMES = [
  'avatar-one', 'avatar-two', 'avatar-three', 'avatar-four', 'avatar-five',
  'avatar-six', 'avatar-seven', 'avatar-eight', 'avatar-nine', 'avatar-teen', 'avatar-eleven'
];

export const FALLBACK_AGENT_AVATAR_FILENAME = 'default.webp';

// 若是预设头像（无论存的是 .svg/.webp），统一返回对应 .webp 路径（由 scripts/convert-avatars-webp.cjs 生成）
export const toWebpPresetAvatar = (src: string): string => {
  const base = (src.split('/').pop() || '').toLowerCase();
  const name = PRESET_AVATAR_NAMES.find(n => base === `${n}.svg` || base === `${n}.webp`);
  if (!name) return src;
  const dir = src.slice(0, src.lastIndexOf('/') + 1);
  return `${dir}${name}.webp`;
};

/**
 * 头像 <img> 加载失败时的统一兜底：回退到默认头像 avatar-one.webp。
 * 返回值不会再触发二次回退，避免 onError 死循环。
 */
export const handleAvatarImgError = (_failedSrc: string): string => {
  return `${import.meta.env.BASE_URL}${FALLBACK_AGENT_AVATAR_FILENAME}`;
};

export const isAgentImageAvatar = (icon?: string | null): boolean => {
  const normalized = icon?.trim() ?? '';
  if (!normalized) return false;
  if (normalized.startsWith(DESIGNED_AGENT_AVATAR_PREFIX)) return false;

  const lower = normalized.toLowerCase();
  return normalized.startsWith('http://')
    || normalized.startsWith('https://')
    || normalized.startsWith('data:image/')
    || normalized.startsWith('/')
    || lower.startsWith('avatar-')
    || lower.includes('/avatar-')
    || IMAGE_EXTENSIONS.some((extension) => lower.endsWith(extension));
};

export const resolveAgentImageAvatarSrc = (
  icon?: string | null,
  fallback = FALLBACK_AGENT_AVATAR_FILENAME,
): string => {
  const normalized = icon?.trim() || fallback;
  if (
    normalized.startsWith('http://')
    || normalized.startsWith('https://')
    || normalized.startsWith('data:image/')
    || normalized.startsWith('/')
  ) {
    return toWebpPresetAvatar(normalized);
  }

  return toWebpPresetAvatar(`${import.meta.env.BASE_URL}${normalized}`);
};
