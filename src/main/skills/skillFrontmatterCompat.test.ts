// 11-16 frontmatter 兼容层单测。用例取自真实事故(2026-11-16 product-survey:
// `version:1.0.0` 冒号后无空格,runtime "Skipping invalid skill" 丢弃整个技能)。
import { describe, expect, it } from 'vitest';

import { normalizeFrontmatterForRuntime } from './skillFrontmatterCompat';

// 事故现场解密出的明文 frontmatter(nameZh 是装机侧补的,version 行是市场包原始的)。
const INCIDENT_PLAIN = [
  '---',
  'name: "product-survey"',
  'nameZh: "产品调查"',
  'description: "产品调查、产品评分、调研 KoniKoni 或 Workbuddy 时触发；用 ask_user 收集产品与评分，生成 Markdown 调查文档。"',
  'version:1.0.0',
  '---',
  '',
  '# 产品调查',
  '正文内容不动。',
].join('\n');

describe('normalizeFrontmatterForRuntime', () => {
  it('fixes the incident case: colon without space (version:1.0.0)', () => {
    const result = normalizeFrontmatterForRuntime(INCIDENT_PLAIN);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plain).toContain('version: 1.0.0');
    expect(result.plain).not.toContain('version:1.0.0');
    // 其余行原样保留。
    expect(result.plain).toContain('name: "product-survey"');
    expect(result.plain).toContain('nameZh: "产品调查"');
    // 正文不动。
    expect(result.plain).toContain('# 产品调查');
    expect(result.plain).toContain('正文内容不动。');
  });

  it('recovers unquoted colon-rich freeform fields by quoting them', () => {
    const raw = '---\nname: demo\ndescription: 收集: 评分与反馈\n---\n# demo\n';
    const result = normalizeFrontmatterForRuntime(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plain).toContain('description: "收集: 评分与反馈"');
  });

  it('rejects a genuinely broken frontmatter with the offending line', () => {
    const raw = '---\nname: "unterminated\ndescription: ok\n---\nbody';
    const result = normalizeFrontmatterForRuntime(raw);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // js-yaml 对未闭合引号报流末位置(mark 出界走通用分支),但消息自带代码帧,
    // 出错行原文包含在 reason 里。
    expect(result.reason).toContain('name: "unterminated');
    expect(result.reason).toContain('解析失败');
  });

  it('rejects a non-mapping frontmatter (sequence document)', () => {
    const raw = '---\n- a\n- b\n---\nbody';
    const result = normalizeFrontmatterForRuntime(raw);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('映射');
  });

  it('passes through plaintext without frontmatter untouched', () => {
    const raw = '# 只有正文\n没有 frontmatter 的技能按目录名加载。';
    const result = normalizeFrontmatterForRuntime(raw);
    expect(result).toEqual({ ok: true, plain: raw });
  });

  it('normalizes CRLF frontmatter like the runtime does', () => {
    const raw = '---\r\nname: demo\r\nversion:1.0.0\r\n---\r\n# body\r\n';
    const result = normalizeFrontmatterForRuntime(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plain).toContain('version: 1.0.0');
    // frontmatter 块内容归一为 LF(分隔符行的 \r 由 runtime normalizeFrontmatterContent 处理)。
    expect(result.plain).toContain('name: demo\nversion: 1.0.0');
  });

  it('does not touch quoted values that already contain colons', () => {
    const raw = '---\nname: demo\ndescription: "已引号: 冒号安全"\n---\nbody';
    const result = normalizeFrontmatterForRuntime(raw);
    expect(result).toEqual({ ok: true, plain: raw });
  });
});
