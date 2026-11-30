const anchorPattern = /^\/@clause\/clause_[a-f0-9]{24}$/;
const factPattern = /^fact_[a-f0-9]{24}$/;
const selectorKeys = new Set(['_editPath', 'path', 'paths', 'factId', 'id']);

export const modelIdentifierInstructions = '程序已把编辑地址和事实编号转换为本次请求的短选项（如 /@clause/1、fact_1）。只复制 inputs 中实际提供的选项，不生成哈希，不猜编号。短选项只在本次请求有效，程序会精确还原内部编号；正文、原文引用和业务数值保持原样。';

export function createModelIdentifiers(variables: Record<string, unknown>) {
  const forward = new Map<string, string>();
  let anchors = 0;
  let facts = 0;
  const collect = (value: unknown, key = ''): void => {
    if (typeof value === 'string' && !forward.has(value)) {
      if (key === '_editPath' && anchorPattern.test(value)) forward.set(value, `/@clause/${++anchors}`);
      if ((key === 'factId' || key === 'id') && factPattern.test(value)) forward.set(value, `fact_${++facts}`);
    } else if (Array.isArray(value)) value.forEach(item => collect(item, key));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([childKey, child]) => collect(child, childKey));
  };
  collect(variables);
  if (!forward.size) return undefined;
  const reverse = new Map([...forward].map(([stored, model]) => [model, stored]));
  const selector = (value: string, mapping: Map<string, string>) => {
    const anchor = /^(\/@clause\/[^/]+)(\/.*)?$/.exec(value);
    return anchor && mapping.has(anchor[1]) ? `${mapping.get(anchor[1])}${anchor[2] ?? ''}` : mapping.get(value) ?? value;
  };
  const rewrite = (value: unknown, mapping: Map<string, string>, key = ''): unknown => {
    if (typeof value === 'string') return selectorKeys.has(key) ? selector(value, mapping) : value;
    if (Array.isArray(value)) return value.map(item => rewrite(item, mapping, key));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, rewrite(child, mapping, childKey)]));
  };
  return {
    encode: (value: unknown) => rewrite(value, forward),
    decode: (value: unknown) => rewrite(value, reverse),
    feedback: (text: string) => text.replace(/\/@clause\/clause_[a-f0-9]{24}\b|\bfact_[a-f0-9]{24}\b/g, id => forward.get(id) ?? id),
  };
}
