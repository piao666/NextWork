import { describe, expect, test } from 'vitest';

import { isMostlyChinese } from './textLanguage';

describe('isMostlyChinese', () => {
  test('中文夹算式的思考内容不算「需要翻译」（2026-10-19 回归）', () => {
    // 用户实证：一段纯中文的算题思考，因为数字/标点占了分母，旧口径算出 27%
    // → 被判成「不是中文」→ 出了「译成中文」按钮 → 点了巨慢还报「翻译失败」。
    const reasoning = `简单计算题，直接算。

1. 年收入：5000万
2. 毛利率：45%
3. 毛利 = 5000 × 45% = 2250万
4. 运营费用：2000万
5. 税前利润 = 毛利 - 运营费用 = 2250 - 2000 = 250万
6. 所得税率：25%
7. 税后净利润 = 250 × (1-25%) = 187.5万`;

    expect(isMostlyChinese(reasoning)).toBe(true);
  });

  test('纯数字与算式没有可翻的自然语言，同样不必翻译', () => {
    expect(isMostlyChinese('5000 × 45% = 2250万')).toBe(true);
    expect(isMostlyChinese('5000 × 45% = 2250')).toBe(true);
    expect(isMostlyChinese('1234567890')).toBe(true);
    expect(isMostlyChinese('=== --- >>>')).toBe(true);
  });

  test('英文与中英夹杂照旧要翻', () => {
    expect(isMostlyChinese('Hello world, this is a long English paragraph.')).toBe(false);
    expect(isMostlyChinese('下面这段实现：\n```python\nclass TenantScheduler:\n    pass\n```')).toBe(false);
  });

  test('空文本不算中文', () => {
    expect(isMostlyChinese('')).toBe(false);
  });
});