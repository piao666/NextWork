import { describe, expect, test } from 'vitest';

import { hasMediaGenerationIntent } from './libs/agentEngine/mediaGenerationTurnInstruction';
import { isMediaGenerationTurn } from './mediaTurnModelRouting';

/**
 * 判定口径的锁：媒体轮（= 由 agent 默认模型驱动、忽略手选对话模型）怎么判。
 * 产品边界与「为什么没有跨轮延续」见 src/main/mediaTurnModelRouting.ts 顶部注释。
 */
describe('isMediaGenerationTurn', () => {
  test('本轮措辞命中生图 → 媒体轮', () => {
    expect(isMediaGenerationTurn('生成一张粉色沙滩大海的图片')).toBe(true);
  });

  test('生视频措辞同样命中', () => {
    expect(isMediaGenerationTurn('帮我生成一段海边日落的视频')).toBe(true);
  });

  test('普通对话不是媒体轮', () => {
    expect(isMediaGenerationTurn('今天天气怎么样')).toBe(false);
    expect(isMediaGenerationTurn('帮我解释一下这段代码')).toBe(false);
  });

  /**
   * 2026-10-10 真机报障的回归锁：用户手选 kimi-k3 生完图，紧接着一句「你好」
   * 被旧版跨轮标记判成媒体轮、改由 agent 默认模型驱动，消息标签显示成
   * qwen3.6-flash。跨轮延续已撤掉，这里锁死「紧跟生图之后的普通对话仍是普通轮」。
   */
  test('生图之后紧跟的普通对话恢复手选（跨轮延续已撤掉）', () => {
    expect(isMediaGenerationTurn('你好')).toBe(false);
    expect(isMediaGenerationTurn('谢谢')).toBe(false);
    // 不带"生成"措辞的追问同样不再中立化 —— 这是撤掉跨轮的已知代价（用户接受）。
    expect(isMediaGenerationTurn('再大一点')).toBe(false);
  });

  test('空措辞不是媒体轮', () => {
    expect(isMediaGenerationTurn('')).toBe(false);
    expect(isMediaGenerationTurn(undefined)).toBe(false);
  });
});

/**
 * 直接锁住复用的措辞判据：媒体轮判定借的就是它，改了词表就等于改了路由行为。
 */
describe('hasMediaGenerationIntent', () => {
  test('显式生图/生视频措辞命中', () => {
    expect(hasMediaGenerationIntent('生成一张海报')).toBe(true);
    expect(hasMediaGenerationIntent('生图：粉色沙滩')).toBe(true);
    expect(hasMediaGenerationIntent('画个卡通头像')).toBe(true);
    expect(hasMediaGenerationIntent('生成一段视频')).toBe(true);
  });

  test('只有名词、没有生成动作的措辞不命中', () => {
    expect(hasMediaGenerationIntent('这张图片挺好看的')).toBe(false);
    expect(hasMediaGenerationIntent('视频会议怎么开')).toBe(false);
  });

  test('普通对话不命中（媒体轮不能在这里误判）', () => {
    expect(hasMediaGenerationIntent('今天天气怎么样')).toBe(false);
    expect(hasMediaGenerationIntent('帮我解释一下这段代码')).toBe(false);
    expect(hasMediaGenerationIntent('')).toBe(false);
    expect(hasMediaGenerationIntent(undefined)).toBe(false);
  });
});