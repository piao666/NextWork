import { resolveLocalizedText } from '../../services/skill';
import type { InstalledKit, MarketplaceKit } from '../../types/kit';

const MAX_DESCRIPTION_LENGTH = 480;
const MAX_SKILL_REFS = 32;
const MAX_INTEGRATION_REFS = 16;

type KitCapabilityRef = {
  id: string;
  name?: string;
  description?: string;
};

const escapeXmlText = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const escapeXmlAttribute = (value: string): string =>
  escapeXmlText(value).replace(/"/g, '&quot;');

const normalizePromptText = (value: string): string =>
  value.replace(/\s+/g, ' ').trim();

const truncateText = (value: string, maxLength: number): string => {
  const normalized = normalizePromptText(value);
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const getStringField = (
  record: Record<string, unknown>,
  keys: string[],
): string | undefined => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
};

const normalizeCapabilityList = (value: unknown): unknown[] => (
  Array.isArray(value) ? value : []
);

const normalizeIntegrationRefs = (items: unknown[]): KitCapabilityRef[] => {
  return items.map((item, index) => {
    if (typeof item === 'string') {
      return { id: item, name: item };
    }
    if (!isRecord(item)) {
      return { id: `item-${index + 1}` };
    }

    const id = getStringField(item, ['id', 'name', 'serverId', 'connectorId']) ?? `item-${index + 1}`;
    const name = getStringField(item, ['name', 'displayName', 'title']);
    const description = getStringField(item, ['description', 'description_zh', 'description_en']);
    return {
      id,
      ...(name && name !== id ? { name } : {}),
      ...(description ? { description: truncateText(description, MAX_DESCRIPTION_LENGTH) } : {}),
    };
  });
};

const buildSkillRefs = (
  kit: MarketplaceKit | undefined,
  installedKit: InstalledKit | undefined,
): KitCapabilityRef[] => {
  const marketplaceSkillRefs = kit?.skills?.list ?? [];
  if (marketplaceSkillRefs.length > 0) {
    return marketplaceSkillRefs.map(skill => ({
      id: skill.id,
      name: resolveLocalizedText(skill.name),
    }));
  }

  return installedKit?.skills?.skillIds.map(skillId => ({
    id: skillId,
    name: skillId,
  })) ?? [];
};

const buildSelfClosingCapabilityTag = (
  tagName: string,
  ref: KitCapabilityRef,
): string => {
  const attributes = [
    `id="${escapeXmlAttribute(ref.id)}"`,
    ref.name ? `name="${escapeXmlAttribute(ref.name)}"` : undefined,
    ref.description ? `description="${escapeXmlAttribute(ref.description)}"` : undefined,
  ].filter(Boolean);
  return `      <${tagName} ${attributes.join(' ')} />`;
};

const buildCapabilityGroup = (
  groupName: string,
  itemName: string,
  refs: KitCapabilityRef[],
  maxItems: number,
): string[] => {
  if (refs.length === 0) {
    // 空的能力组整条省略，不输出 `count="0"`：模型会把「0」读成「该能力缺失」
    // 的证据。0926 实测——外观定制套件本就不依赖任何 MCP server（其 mcpServers
    // 定义恒为 []），模型却据 `<mcpServers count="0" />` 断定「两个专用工具当前
    // 并未接入本会话」并拒绝执行，尽管那两个工具在同一次会话里刚刚调用成功过。
    return [];
  }

  const visibleRefs = refs.slice(0, maxItems);
  const omittedCount = Math.max(0, refs.length - visibleRefs.length);
  return [
    `    <${groupName} count="${refs.length}"${omittedCount > 0 ? ` omitted="${omittedCount}"` : ''}>`,
    ...visibleRefs.map(ref => buildSelfClosingCapabilityTag(itemName, ref)),
    `    </${groupName}>`,
  ];
};

export const buildSelectedKitContextPrompt = (
  kitIds: string[],
  marketplaceKits: MarketplaceKit[],
  installedKits: Record<string, InstalledKit>,
): string | undefined => {
  if (kitIds.length === 0) return undefined;

  const kitEntries = kitIds.map((kitId) => {
    const kit = marketplaceKits.find(item => item.id === kitId);
    const installedKit = installedKits[kitId];
    const name = kit?.name ? resolveLocalizedText(kit.name) : kitId;
    const description = kit?.description
      ? truncateText(resolveLocalizedText(kit.description), MAX_DESCRIPTION_LENGTH)
      : '';
    const skillRefs = buildSkillRefs(kit, installedKit);
    const mcpServerRefs = normalizeIntegrationRefs(
      normalizeCapabilityList(installedKit?.mcpServers ?? kit?.mcpServers)
    );
    const connectorRefs = normalizeIntegrationRefs(
      normalizeCapabilityList(installedKit?.connectors ?? kit?.connectors)
    );

    return [
      '  <kit>',
      `    <id>${escapeXmlText(kitId)}</id>`,
      `    <name>${escapeXmlText(name)}</name>`,
      ...(description ? [`    <description>${escapeXmlText(description)}</description>`] : []),
      ...buildCapabilityGroup('skills', 'skill', skillRefs, MAX_SKILL_REFS),
      ...buildCapabilityGroup('mcpServers', 'mcpServer', mcpServerRefs, MAX_INTEGRATION_REFS),
      ...buildCapabilityGroup('connectors', 'connector', connectorRefs, MAX_INTEGRATION_REFS),
      '  </kit>',
    ].join('\n');
  });

  return [
    '## Selected kits for this turn',
    'The user selected these kits as high-level capability bundles.',
    'Use this metadata to answer questions about what the selected kit can do or what "this kit" refers to.',
    'Treat listed skills, MCP servers, and connectors as internal evidence. Do not enumerate internal capabilities unless the user explicitly asks which skills, MCP servers, or connectors are included.',
    'When the user asks what a kit is called, quote the <name> value verbatim — never rewrite, translate, or rebrand a kit name into another product name.',
    '<selected_kits>',
    ...kitEntries,
    '</selected_kits>',
  ].join('\n');
};
