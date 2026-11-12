import { describe, expect, test } from 'vitest';

import { fixedPhraseDictionaryView, lookupFixedTranslation } from './translateDictionary';

describe('lookupFixedTranslation', () => {
  test('固定套话命中：报障原文里的高频短语逐个翻', () => {
    // 2026-11-09 报障（娱乐新闻 cron 轮 thinking）原文里反复出现的套话。
    expect(lookupFixedTranslation('This seems fresh')).toBe('这个看起来是新消息');
    expect(lookupFixedTranslation('This is a fresh topic')).toBe('这是个新话题');
    expect(lookupFixedTranslation('This could be interesting')).toBe('这个可能有点意思');
    expect(lookupFixedTranslation('The previous runs covered:')).toBe('之前的轮次已覆盖：');
  });

  test('大小写与首尾空白不敏感；trim 后为空不查', () => {
    expect(lookupFixedTranslation('  this seems fresh  ')).toBe('这个看起来是新消息');
    expect(lookupFixedTranslation('THIS SEEMS FRESH')).toBe('这个看起来是新消息');
    expect(lookupFixedTranslation('   ')).toBeNull();
    expect(lookupFixedTranslation('')).toBeNull();
  });

  test('未命中的自由文本返回 null（调用方继续走在线模型）', () => {
    // 模板长句骨架固定但变量在尾部——刻意不收进词典（见 translateDictionary 文件头）。
    expect(lookupFixedTranslation(
      'Let me search for more specific entertainment news to find fresh topics',
    )).toBeNull();
    expect(lookupFixedTranslation('Blue')).toBeNull();
    expect(lookupFixedTranslation('这是一段中文')).toBeNull();
  });

  test('词典全体条目：键小写无空白、译文含中文（调用方以 containsChinese 判成功）', () => {
    for (const [key, value] of Object.entries(fixedPhraseDictionaryView)) {
      expect(key, `键「${key}」必须小写且无首尾空白`).toBe(key.trim().toLowerCase());
      expect(value, `「${key}」的译文必须含中文`).toMatch(/[一-龥]/);
    }
  });
});
