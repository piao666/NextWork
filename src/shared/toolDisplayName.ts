import { ProtectedBrandPhrase } from './branding/protectedBrandPhrases';

const EXACT_TOOL_NAME_MAP: Record<string, string> = {
  'lobsterai_image_generate': '图片生成',
  'lobsterai_video_generate': '视频生成',
  'lobsterai_skin_manage': ProtectedBrandPhrase.SkinKitZh,
  'nextclaw_image_generate': '图片生成',
  'nextclaw_video_generate': '视频生成',
  'nextwork_image_generate': '图片生成',
  'nextwork_video_generate': '视频生成',
  'nextwork_skin_manage': ProtectedBrandPhrase.SkinKitZh,
  'mcp__nextclaw-media-tools__generate_image': '图片生成',
  'mcp__nextwork-media-tools__generate_image': '图片生成',
  'mcp_nextclaw_media_tools_generate_image': '图片生成',
  'mcp_nextwork_media_tools_generate_image': '图片生成',
};

const MCP_DOUBLE_UNDERSCORE_PATTERN = /^mcp__([^_][\s\S]*?)__([^_][\s\S]*)$/i;

const humanizeToolLeaf = (toolLeaf: string): string => {
  const normalized = toolLeaf.trim().toLowerCase();
  if (!normalized) return toolLeaf;

  switch (normalized) {
    case 'generate_image':
      return '图片生成';
    case 'generate_video':
      return '视频生成';
    default:
      return toolLeaf;
  }
};

export const getBrandedToolDisplayName = (toolName: string | undefined): string | null => {
  if (!toolName) return null;

  const trimmed = toolName.trim();
  const normalized = trimmed.toLowerCase();
  const exact = EXACT_TOOL_NAME_MAP[normalized];
  if (exact) return exact;

  const doubleUnderscoreMatch = trimmed.match(MCP_DOUBLE_UNDERSCORE_PATTERN);
  if (doubleUnderscoreMatch) {
    return humanizeToolLeaf(doubleUnderscoreMatch[2]);
  }

  if (normalized.includes('nextclaw-media-tools') || normalized.includes('nextwork-media-tools')) {
    if (normalized.includes('generate_image')) return '图片生成';
    if (normalized.includes('generate_video')) return '视频生成';
  }

  return null;
};
