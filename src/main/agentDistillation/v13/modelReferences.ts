import { rewriteContentProvenance } from '../v133/contentProvenance';
import { splitDerivation, withDerivation } from '../v133/derivation';

const storedReferencePattern = /^ev_[a-f0-9]{16}$/;
const modelReferencePattern = /^(?:ev_[a-zA-Z0-9]+|ref_\d+)$/;
const referenceSeparator = /[\s,，｜|;；]+/u;

export const modelReferenceInstructions = '本次请求的来源编号已由程序转换为短编号 ref_1、ref_2 等。此协议优先于旧的 ev_ 示例：evidence 只选择当前来源清单中的完整 id，多条可用数组或｜连接。若当前schema要求{id,quote}引用对象，则每个id字段只能使用一个短编号，多个来源分别返回多个{id,quote}对象，每个quote仍为对应单个来源的连续原文，不拼接、概括或插入省略号，不能将引用对象改成编号字符串。编号是不可修改的选项，不自行生成、缩写或猜测；程序会还原真实引用。短编号只对本次请求有效，不能使用上轮编号。规则推导、岗位通用补全及其依据编号只能写在evidence中，action/value/text/name正文只写实际内容，不带引用元数据前缀。其他字段和原文内容不得随编号改写。';

export function createModelReferences(variables: Record<string, unknown>) {
  const toModel = new Map<string, string>();
  for (const key of ['sources', '证据来源清单', '文档正文']) {
    const catalog = variables[key];
    if (!Array.isArray(catalog)) continue;
    for (const item of catalog) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !storedReferencePattern.test(item.id)
        || typeof item.text !== 'string' || typeof item.label !== 'string' || typeof item.src !== 'string') continue;
      if (!toModel.has(item.id)) toModel.set(item.id, `ref_${toModel.size + 1}`);
    }
  }
  if (!toModel.size) return undefined;
  const fromModel = new Map([...toModel].map(([stored, model]) => [model, stored]));
  const rewrite = (value: unknown, mapping: Map<string, string>, evidence = false): unknown => {
    if (typeof value === 'string' && evidence) {
      const { kind, basis } = splitDerivation(value);
      const ids = basis.trim().split(referenceSeparator);
      return ids.every(id => modelReferencePattern.test(id)) ? withDerivation(kind, ids.map(id => mapping.get(id) ?? id).join('｜')) : value;
    }
    if (Array.isArray(value)) return value.map(item => rewrite(item, mapping, evidence));
    if (!value || typeof value !== 'object') return value;
    const item = value as Record<string, unknown>;
    const evidencePatch = typeof item.path === 'string' && /\/evidence(?:\/\d+)?$/.test(item.path);
    const contentPatch = typeof item.path === 'string' && /\/(?:action|value|text|name)$/.test(item.path);
    return Object.fromEntries(Object.entries(item).map(([key, child]) => [key,
      key === 'id' && typeof child === 'string' ? mapping.get(child) ?? (child.split(referenceSeparator).length > 1
        && child.split(referenceSeparator).every(id => mapping.has(id)) ? child.split(referenceSeparator).map(id => mapping.get(id)!) : child)
        : key === 'id' && Array.isArray(child) ? child.map(id => typeof id === 'string' ? mapping.get(id) ?? id : id)
        : key === 'label' && typeof child === 'string' && child === item.id ? mapping.get(child) ?? child
        : key === 'reason' && typeof child === 'string' && mapping === fromModel
          ? child.replace(/\bref_\d+\b/g, id => mapping.get(id) ?? id)
        : typeof child === 'string' && ((typeof item.evidence === 'string' || Array.isArray(item.evidence))
          && ['action', 'value', 'text', 'name'].includes(key) || key === 'value' && contentPatch)
          ? rewriteContentProvenance(child, mapping)
        : rewrite(child, mapping, key === 'evidence' || (key === 'value' && evidencePatch))]));
  };
  return {
    encode: (value: unknown) => rewrite(value, toModel),
    decode: (value: unknown) => rewrite(value, fromModel),
    feedback: (text: string) => text.replace(/\bev_[a-zA-Z0-9]+\b/g, id => toModel.get(id) ?? id),
  };
}
