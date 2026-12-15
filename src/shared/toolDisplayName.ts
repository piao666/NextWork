import { ProtectedBrandPhrase } from './branding/protectedBrandPhrases';
import { SHEET_AGENT_MCP_SERVER_NAME, SheetAgentTool } from './office/sheet/sheetAgent';
import { SLIDES_AGENT_MCP_SERVER_NAME, SlidesAgentTool } from './office/slides/slidesAgent';
import { WORD_AGENT_MCP_SERVER_NAME, WordAgentTool } from './office/word/wordAgent';

/**
 * 内置 Office 编辑器 MCP 工具（lobster-excel / lobster-word / lobster-ppt）的显示名。
 * 引擎上报的工具名是 `<server>__<tool>`（如 `lobster-excel__excel_read`），
 * 原样展示会把内部服务名透给用户，这里按工具叶子名翻成产品文案。
 */
const OFFICE_TOOL_DISPLAY_NAMES: Record<string, string> = {
  [SheetAgentTool.Read]: '读取表格',
  [SheetAgentTool.Edit]: '编辑表格',
  [WordAgentTool.Read]: '读取文档',
  [WordAgentTool.Edit]: '编辑文档',
  [WordAgentTool.ResolveRevisions]: '处理修订',
  [SlidesAgentTool.Read]: '读取演示文稿',
  [SlidesAgentTool.Edit]: '编辑演示文稿',
};

const OFFICE_MCP_SERVER_NAMES = new Set<string>([
  SHEET_AGENT_MCP_SERVER_NAME,
  WORD_AGENT_MCP_SERVER_NAME,
  SLIDES_AGENT_MCP_SERVER_NAME,
]);

/**
 * 内置 MCP 服务的工具名：`lobster-excel__excel_read`，或 tool_describe / tool_call
 * 里出现的完整 id `mcp:lobster-excel:lobster-excel__excel_read`。
 */
const LOBSTER_MCP_TOOL_PATTERN = /^(?:mcp:[a-z0-9-]+:)?(lobster-[a-z0-9-]+)__([a-z0-9_]+)$/i;

const getLobsterMcpToolDisplayName = (toolName: string): string | null => {
  const match = toolName.match(LOBSTER_MCP_TOOL_PATTERN);
  if (!match) return null;
  const server = match[1].toLowerCase();
  const leaf = match[2].toLowerCase();
  if (OFFICE_MCP_SERVER_NAMES.has(server)) {
    return OFFICE_TOOL_DISPLAY_NAMES[leaf] ?? leaf;
  }
  // 其它内置 lobster-* 服务：至少抹掉内部服务名前缀，只留工具叶子名。
  return leaf;
};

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

  const lobsterMcp = getLobsterMcpToolDisplayName(trimmed);
  if (lobsterMcp) return lobsterMcp;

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
