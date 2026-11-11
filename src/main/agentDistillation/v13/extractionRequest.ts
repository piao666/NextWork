import { ExtractionKey } from '../../../shared/agentDistillation/v13';
import schemaV131 from '../v131/prompts/schema.json';
import schemaV132 from '../v132/prompts/schema.json';
import schemaV133 from '../v133/prompts/schema.json';
import schemaV140 from '../v140/prompts/schema.json';
import schema from './prompts/schema.json';

export const extractionRequestPolicy = 'slice-schema-evidence-v2';
export const reconciliationRequestPolicy = 'conflicts-schema-v1';
const bundledSchemas = new Set([schema.text, schemaV131.text, schemaV132.text, schemaV133.text, schemaV140.text]);
export const extractionEvidenceInstructions = '证据定位协议：文档引用中的“文件名§章节”应优先直接使用 inputs.文档正文 中的 label（包括 paragraph 编号），也可引用该文件中真实存在的 Markdown 章节标题。表单摘录须来自所写字段，不能把“希望帮你做什么”的内容标为“任务安排”。evidence 中每段须为原 label + 中文冒号 + 一段连续原文；不同段落分别引用并用“｜另见：”连接。引用尽量摘取能支持结论的一句原文，无需复制整个段落；跨行可分别引用各行并重复 label，不能用竖线或空格代替原文换行。只允许统一 CRLF/LF 换行，不得删除换行后拼接、添加省略号或改写摘录。';

function commonConstraints(original: string): string {
  const start = original.indexOf('## 6. 通用约束');
  const end = original.indexOf('## 7.');
  return original.slice(start, end < 0 ? undefined : end);
}

export function reconciliationSchemaForRequest(original: string): string {
  if (!bundledSchemas.has(original)) return original;
  const start = original.indexOf('### conflicts（');
  const end = original.indexOf('## 4. 输入变量');
  return `# 本次对账输出 schema\n\n${original.slice(start, end)}${commonConstraints(original)}`;
}

export function extractionSchemaForRequest(original: string, key: ExtractionKey): string {
  if (!bundledSchemas.has(original)) return original;
  const shared = original.slice(original.indexOf('## 1. 字段三态'), original.indexOf('## 3. 各切片'));
  const slices = original.slice(original.indexOf('## 3. 各切片'), original.indexOf('## 4. 输入变量'));
  const section = slices.split(/(?=^### )/m).find(part => part.startsWith(`### ${key}（`));
  if (!section) return original;
  const constraints = commonConstraints(original);
  const effectiveRules = (original === schemaV133.text || original === schemaV140.text) ? original.slice(0, original.indexOf('## 1. 字段三态')) : '';
  return `# 本次提取 schema：${key}\n\n${effectiveRules}${shared}${section}${constraints}`;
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

export function extractionFragmentRules(original: string, key: ExtractionKey): string {
  if (![...bundledSchemas].some(schema => original.startsWith(extractionSchemaForRequest(schema, key)))) return original;
  const start = original.indexOf(`### ${key}（`);
  const end = original.indexOf('## 6. 通用约束', start);
  return start >= 0 && end > start ? original.slice(0, start) + original.slice(end) : original;
}
