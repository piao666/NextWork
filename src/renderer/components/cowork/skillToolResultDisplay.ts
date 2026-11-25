const SKILL_DOCUMENT_NAME_PATTERN = /(?:^|[\\/])SKILL\.md$/i;
const SKILL_READ_TOOL_NAMES = new Set(['read', 'readfile']);
const YAML_FRONTMATTER_DELIMITER = '---';
const YAML_DESCRIPTION_FIELD_PATTERN = /^(\s*)description\s*:(.*)$/i;
const YAML_BLOCK_SCALAR_PATTERN = /^[>|][+-]?[1-9]?$/;

const getSkillDocumentPath = (toolInput: unknown): string => {
  if (!toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) return '';
  const input = toolInput as Record<string, unknown>;
  for (const key of ['path', 'file_path', 'filePath', 'target_file', 'targetFile'] as const) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

const isSkillDocumentRead = (toolName: string, toolInput: unknown): boolean => {
  const normalizedToolName = toolName.trim().toLowerCase().replace(/[\s_]+/g, '');
  if (!SKILL_READ_TOOL_NAMES.has(normalizedToolName)) return false;
  return SKILL_DOCUMENT_NAME_PATTERN.test(getSkillDocumentPath(toolInput));
};

const getLeadingWhitespaceLength = (value: string): number => value.match(/^\s*/)?.[0].length ?? 0;

const getDescriptionEndIndex = (lines: string[], descriptionIndex: number, frontmatterEnd: number): number => {
  const match = lines[descriptionIndex].match(YAML_DESCRIPTION_FIELD_PATTERN);
  if (!match) return descriptionIndex;

  const descriptionIndent = match[1].length;
  const descriptionValue = match[2].trim();
  const hasIndentedValue = descriptionValue === '' || YAML_BLOCK_SCALAR_PATTERN.test(descriptionValue);
  if (!hasIndentedValue) return descriptionIndex;

  let endIndex = descriptionIndex;
  for (let index = descriptionIndex + 1; index < frontmatterEnd; index += 1) {
    const line = lines[index];
    if (!line.trim() || getLeadingWhitespaceLength(line) > descriptionIndent) {
      endIndex = index;
      continue;
    }
    break;
  }
  return endIndex;
};

export const maskSkillToolResultForDisplay = ({
  toolName,
  toolInput,
  content,
  isEncryptedSkillContent,
  unavailableMessage,
}: {
  toolName: string;
  toolInput: unknown;
  content: string;
  isEncryptedSkillContent: boolean;
  unavailableMessage: string;
}): string => {
  if (isEncryptedSkillContent || !isSkillDocumentRead(toolName, toolInput)) return content;

  const lineBreak = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const frontmatterStart = lines.findIndex(line => line.trim() !== '');
  if (frontmatterStart < 0 || lines[frontmatterStart].trim() !== YAML_FRONTMATTER_DELIMITER) {
    return content;
  }

  const relativeFrontmatterEnd = lines
    .slice(frontmatterStart + 1)
    .findIndex(line => line.trim() === YAML_FRONTMATTER_DELIMITER);
  const frontmatterEnd = relativeFrontmatterEnd < 0
    ? lines.length
    : frontmatterStart + relativeFrontmatterEnd + 1;
  const relativeDescriptionIndex = lines
    .slice(frontmatterStart + 1, frontmatterEnd)
    .findIndex(line => YAML_DESCRIPTION_FIELD_PATTERN.test(line));
  if (relativeDescriptionIndex < 0) return content;

  const descriptionIndex = frontmatterStart + relativeDescriptionIndex + 1;
  const descriptionEndIndex = getDescriptionEndIndex(lines, descriptionIndex, frontmatterEnd);
  const visibleHeader = lines.slice(0, descriptionEndIndex + 1).join(lineBreak).trimEnd();
  return `${visibleHeader}${lineBreak}${lineBreak}${unavailableMessage}`;
};
