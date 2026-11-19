/**
 * `memoryDedup` 的单测。
 *
 * 这套算法原先只被 `coworkStore.ts` 的 SQLite 记忆路径使用，WA 抽出后要接到
 * `openclawMemoryFile.ts` 的 MEMORY.md 写入路径，因此这里把「什么算近重复」
 * 的实际行为钉死 —— 特别是中文：算法是**字符 bigram Dice + 词频重叠**，
 * 不做同义词/语义embedding 判定，所以「同义改写」并不必然被识别。
 */
import { describe, expect, it } from 'vitest';

import {
  choosePreferredText,
  NEAR_DUPLICATE_MIN_SCORE,
  normalizeMatchKey,
  normalizeSemanticKey,
  scoreSimilarity,
} from './memoryDedup';

describe('normalizeSemanticKey', () => {
  it('折叠空白、转小写、去标点', () => {
    expect(normalizeSemanticKey('  Hello,   World!!  ')).toBe('hello world');
  });

  it('剥离英文人称前缀', () => {
    expect(normalizeSemanticKey('the user prefers dark mode')).toBe('prefers dark mode');
    expect(normalizeSemanticKey('I prefer dark mode')).toBe('prefer dark mode');
    expect(normalizeSemanticKey('My name is Alice')).toBe('name is alice');
  });

  it('剥离中文人称前缀', () => {
    expect(normalizeSemanticKey('我喜欢深色模式')).toBe('喜欢深色模式');
    expect(normalizeSemanticKey('该用户偏好暗色主题')).toBe('偏好暗色主题');
    expect(normalizeSemanticKey('我的常用语言是中文')).toBe('常用语言是中文');
  });

  it('空输入返回空串', () => {
    expect(normalizeSemanticKey('   ')).toBe('');
    expect(normalizeSemanticKey('!!!')).toBe('');
  });
});

describe('normalizeMatchKey', () => {
  it('保留人称前缀（用于精确指纹），仅归一化大小写/标点/空白', () => {
    expect(normalizeMatchKey('  I   prefer, dark-mode! ')).toBe('i prefer dark mode');
  });
});

describe('scoreSimilarity', () => {
  // scoreSimilarity 不做归一化（与 coworkStore 的调用约定一致：调用方先 normalizeSemanticKey）。
  // 下面的 helper 复现该调用约定。
  const sim = (a: string, b: string) => scoreSimilarity(normalizeSemanticKey(a), normalizeSemanticKey(b));

  it('完全相同 → 1', () => {
    expect(sim('我喜欢深色模式', '我喜欢深色模式')).toBe(1);
    expect(sim('prefer dark mode', 'prefer dark mode')).toBe(1);
  });

  it('仅大小写/标点不同 → 1', () => {
    expect(sim('I prefer Dark Mode.', 'i prefer dark mode')).toBe(1);
    expect(sim('我偏好深色模式。', '我偏好深色模式！')).toBe(1);
  });

  it('英文人称前缀不同 → 高分（前缀应被剥离）', () => {
    // 实测 0.8888888888888888（"prefer dark mode" vs "prefers dark mode"，
    // 字符 bigram Dice 24/27，越过 0.82 阈值）。
    const score = sim('I prefer dark mode', 'the user prefers dark mode');
    expect(score).toBeGreaterThanOrEqual(NEAR_DUPLICATE_MIN_SCORE);
  });

  it('中文反义（喜欢 vs 讨厌）→ 低于阈值', () => {
    // 实测 0.6：字符 bigram Dice = 2*3/(5+5)，仅「深色/色模/模式」三元共享。
    const score = sim('我喜欢深色模式', '我讨厌深色模式');
    expect(score).toBeLessThan(NEAR_DUPLICATE_MIN_SCORE);
  });

  it('中文同义改写 → 实测 0（算法不具备同义判定能力）', () => {
    // 真实行为：0。两串除了「我」前缀外没有任何共享字符 bigram
    //（偏爱深色模式 vs 更喜欢使用暗色主题），词频重叠也是 0。
    // 这里按实测钉死：改算法前请先看 memoryDedup.ts 文件头的迁移约定。
    const score = sim('我偏爱深色模式', '我更喜欢使用暗色主题');
    expect(score).toBe(0);
  });

  it('完全无关 → 0', () => {
    expect(sim('我喜欢深色模式', '明天要开会讨论预算')).toBe(0);
    expect(sim('prefer dark mode', 'schedule the meeting')).toBe(0);
  });

  it('空串任一侧 → 0', () => {
    expect(scoreSimilarity('', normalizeSemanticKey('我喜欢深色模式'))).toBe(0);
    expect(scoreSimilarity(normalizeSemanticKey('我喜欢深色模式'), '')).toBe(0);
  });
});

describe('choosePreferredText', () => {
  it('质量分平手时取更长者', () => {
    // 两者都以「我喜欢」开头（同样 +4），仅长度差 1。
    expect(choosePreferredText('我喜欢深色模式', '我喜欢深色模式啊')).toBe('我喜欢深色模式啊');
    expect(choosePreferredText('我喜欢深色模式啊', '我喜欢深色模式')).toBe('我喜欢深色模式啊');
  });

  it('质量分差 > 1 时取高质量者（即使更短）', () => {
    // 「该用户」开头 -12，长度 9 → -3；「我偏好深色」长度 5 + 4 → 9。
    expect(choosePreferredText('该用户喜欢深色模式', '我偏好深色')).toBe('我偏好深色');
  });

  it('空串一侧直接返回另一侧', () => {
    expect(choosePreferredText('', '我喜欢深色模式')).toBe('我喜欢深色模式');
    expect(choosePreferredText('我喜欢深色模式', '  ')).toBe('我喜欢深色模式');
  });
});
