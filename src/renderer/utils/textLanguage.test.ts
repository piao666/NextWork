import { describe, expect, test } from 'vitest';

import {
  findTranslatableEnglishPhrases,
  isMostlyChinese,
  needsChineseTranslation,
} from './textLanguage';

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

describe('needsChineseTranslation', () => {
  test('中英混排的消息要翻：整段汉字过 30%，但英文行独立成立（2026-11-05 回归）', () => {
    // 用户实证：娱乐新闻推荐轮的 thinking —— 英文思考句 + 誊抄的中文已发清单。
    // 整段口径 isMostlyChinese 判 true（清单汉字占优），旧逻辑整条跳过，
    // 点「译成中文」后英文句纹丝不动。
    const thinking = `Let me search for more fresh entertainment news that hasn't been covered in the previous recommendations.
The previous ones covered:
1. 赵家班交响乐
2. 黄泽林与陈康堤分手
3. 陈柏霖与陈庭萱登记结婚
4. 罗正自曝参加黄子韬徐艺洋婚礼随礼
5. 易烊千玺方辟谣恋情传闻
6. 厉娜凭综艺《后会友期》翻红
7. 刘念被爆"涉嫌职务侵占"
8. 周柯宇深夜与高挑美女同回酒店
9. 黄子弘凡工作室辟谣结婚传闻`;

    expect(isMostlyChinese(thinking)).toBe(true);
    expect(needsChineseTranslation(thinking)).toBe(true);
  });

  test('纯中文（含夹算式）不需要翻', () => {
    expect(needsChineseTranslation('这是一段中文内容，不需要翻译')).toBe(false);
    expect(needsChineseTranslation('1. 年收入：5000万\n2. 毛利率：45%')).toBe(false);
  });

  test('纯英文与英文为主照旧要翻', () => {
    expect(needsChineseTranslation('Hello world, this is a long English paragraph.')).toBe(true);
    expect(needsChineseTranslation('')).toBe(false);
  });

  test('空行与纯数字行不把混排误判成要翻', () => {
    expect(needsChineseTranslation('第一行中文\n\n123\n=== --- >>>')).toBe(false);
  });

  test('同一行内中英夹杂且中文占优：零散单词不算，整句从句算（2026-11-09 修正）', () => {
    // 行内零散英文词（标识符/品牌名）不算 —— 为它们跑一趟模型不值；
    // 但行尾跟着「≥2 个空格相连的拉丁词」从句（中文标题-英文短评形态）算：
    // 旧口径整行跳过导致 "This seems fresh" 一类从句漏翻（报障「部分翻译不彻底」）。
    expect(needsChineseTranslation('用 qwen3.6-plus 模型跑了一轮，输入涨到三十八万八千')).toBe(false);
    expect(needsChineseTranslation('3.于适方发布新增维权说明-This seems fresh')).toBe(true);
    expect(needsChineseTranslation('4.Blue澄清与Lisa恋情，双方均无回应')).toBe(false);
  });
});

describe('findTranslatableEnglishPhrases', () => {
  test('提取 ≥2 个空格相连的拉丁词；单个词不匹配', () => {
    expect(findTranslatableEnglishPhrases('This seems fresh')).toEqual(['This seems fresh']);
    expect(findTranslatableEnglishPhrases('4.Blue澄清与Lisa恋情-This seems fresh'))
      .toEqual(['This seems fresh']);
    expect(findTranslatableEnglishPhrases('用 qwen3.6-plus 模型')).toEqual([]);
  });

  test('中文字符截断短语；同一短语多处出现重复返回，调用方自行去重', () => {
    // "I need to filter out ... like the" 在「赵家班」处被中文截断，各自成段。
    const line = 'I need to filter out the topics like the 赵家班 交响乐，and 易烊千玺方辟谣.';
    expect(findTranslatableEnglishPhrases(line))
      .toEqual(['I need to filter out the topics like the']);
    // 'and' 是单个拉丁词，不构成短语。
    const twice = 'a fresh topic 加一段中文 another fresh topic';
    expect(findTranslatableEnglishPhrases(twice)).toEqual(['a fresh topic', 'another fresh topic']);
  });
});