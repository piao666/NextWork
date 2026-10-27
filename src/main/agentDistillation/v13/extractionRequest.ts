import { ExtractionKey } from '../../../shared/agentDistillation/v13';
import schemaV131 from '../v131/prompts/schema.json';
import schema from './prompts/schema.json';

export const extractionRequestPolicy = 'slice-schema-v1';
export const reconciliationRequestPolicy = 'conflicts-schema-v1';

function commonConstraints(original: string): string {
  const start = original.indexOf('## 6. 通用约束');
  const end = original.indexOf('## 7.');
  return original.slice(start, end < 0 ? undefined : end);
}

export function reconciliationSchemaForRequest(original: string): string {
  if (original !== schema.text && original !== schemaV131.text) return original;
  const start = original.indexOf('### conflicts（');
  const end = original.indexOf('## 4. 输入变量');
  return `# 本次对账输出 schema\n\n${original.slice(start, end)}${commonConstraints(original)}`;
}

export function extractionSchemaForRequest(original: string, key: ExtractionKey): string {
  if (original !== schema.text && original !== schemaV131.text) return original;
  const shared = original.slice(original.indexOf('## 1. 字段三态'), original.indexOf('## 3. 各切片'));
  const slices = original.slice(original.indexOf('## 3. 各切片'), original.indexOf('## 4. 输入变量'));
  const section = slices.split(/(?=^### )/m).find(part => part.startsWith(`### ${key}（`));
  if (!section) return original;
  const constraints = commonConstraints(original);
  return `# 本次提取 schema：${key}\n\n${shared}${section}${constraints}`;
}

export function compactEvidenceCatalog(sources: Array<{ label: string; src: string }>): Array<{ label: string; src: string }> {
  const seen = new Set<string>();
  return sources.flatMap(({ label, src }) => {
    const id = JSON.stringify([label, src]);
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ label, src }];
  });
}
