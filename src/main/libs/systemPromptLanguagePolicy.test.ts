import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

/**
 * [附录C#7 回退修复锁] 2026-10-20 ST-T009：41dc557e 把「内部字段名/枚举值面向用户
 * 换中文说法」两条规则补进了 2026-09-21（4dde9a2e5）就已下线的 AGENTS.md 托管 push
 * 死常量（_MANAGED_LANGUAGE_POLICY_PROMPT），生效通道 resources/SYSTEM_PROMPT.md
 * 「## Language」段从未收到——修的是死代码。本测试锁定规则已在生效通道。
 */
describe('SYSTEM_PROMPT.md language discipline (bug #7 regression lock)', () => {
  const systemPrompt = readFileSync(join(process.cwd(), 'resources', 'SYSTEM_PROMPT.md'), 'utf8');

  test('## Language section is present', () => {
    expect(systemPrompt).toContain('## Language');
  });

  test('rule: internal field names must be explained in Chinese, not verbatim', () => {
    // 关键词：标识符列表 + 至少一个翻译示例（delivery → 投递设置）。
    expect(systemPrompt).toContain('delivery');
    expect(systemPrompt).toContain('sessionTarget');
    expect(systemPrompt).toContain('none');
    expect(systemPrompt).toContain('announce');
    expect(systemPrompt).toContain('投递设置');
    expect(systemPrompt).toContain('未配置自动推送');
    expect(systemPrompt).toContain('自动推送到指定会话');
  });

  test('rule: only list channels actually available in this environment', () => {
    expect(systemPrompt).toContain('实际可用的平台');
    expect(systemPrompt).toContain('不要凭空列举');
  });
});
