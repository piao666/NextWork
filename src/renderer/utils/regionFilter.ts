import { PlatformRegistry, type Platform } from '@shared/platform';

const NEXTCLAW_VISIBLE_IM_PLATFORMS = new Set<Platform>([
  'weixin',
  'dingtalk',
  'feishu',
  'wecom',
  'qq',
]);

/**
 * 根据语言获取可见的 IM 平台
 */
export const getVisibleIMPlatforms = (language: 'zh' | 'en'): readonly Platform[] => {
  const platforms = language === 'zh'
    ? PlatformRegistry.platformsByRegion('china')
    : PlatformRegistry.platforms;

  return platforms.filter(platform => NEXTCLAW_VISIBLE_IM_PLATFORMS.has(platform));
};
