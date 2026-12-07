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

  /**
   * 2026-12-07 诊断包 336e8fdb（Win 测试机 1.2.2）：「生成一张下雪天的北京夜景
   * 照片」被判成非媒体轮 —— 媒体名词表里有英文 `photo`，却没有中文「照片」。于是
   * 这一轮既没注入媒体指令，也没走媒体路由。词表只补这一对译词，不扩别的。
   */
  test('「照片」是媒体名词（2026-12-07 报障 336e8fdb）', () => {
    expect(hasMediaGenerationIntent('生成一张下雪天的北京夜景照片')).toBe(true);
    expect(hasMediaGenerationIntent('画一张照片')).toBe(true);
    expect(hasMediaGenerationIntent('帮我生成两张夜景照片')).toBe(true);
    // 只有名词、没有动作词时仍不命中，与「图片」的口径一致。
    expect(hasMediaGenerationIntent('帮我把这张照片里的文字提取出来')).toBe(false);
    expect(hasMediaGenerationIntent('分析一下这张照片的构图')).toBe(false);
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

  /**
   * 2026-11-02 真机报障的回归锁（研学任务 c6413b03）：3681 字的「根据检查结果
   * 修正平台」长文里，「图片」（检查清单）、「制作」（成果要求）、「生成」（本地
   * 规则说明）分属不同句子，旧版全文共现判成媒体轮 → 手选 kimi-k3 被换成 agent
   * 默认 deepseek-v4.1-flash-1017 → 上游 500 报错。收紧后 OUTPUT 与 ACTION 必须
   * 同句，这类长文不再误判。下面第一条用的是报障原文摘录。
   */
  test('跨句共现的业务长文不是媒体轮（2026-11-02 报障形状）', () => {
    expect(hasMediaGenerationIntent(
      '3. 热点：图片与热点使用同一坐标基准。在不同 PC 宽度下检查相机、处理器的位置。\n'
      + '成果页：至少制作一份完整可查看的示例作品，包含输入、过程、产物和评价。\n'
      + '演示回复继续明确标注为本地规则生成，无需接真实模型。',
    )).toBe(false);
    // 换行也是句边界：检查清单式的条目同样不共现。
    expect(hasMediaGenerationIntent('请核对图片与热点的坐标基准。\n再制作一份示例作品。')).toBe(false);
  });

  test('同句共现仍命中（收紧不能误伤真请求）', () => {
    expect(hasMediaGenerationIntent('帮我做一张海报')).toBe(true);
    expect(hasMediaGenerationIntent('把这段文字渲染成一张图片，放在首页横幅')).toBe(true);
    // 英文同句共现（段内无中文句读）。
    expect(hasMediaGenerationIntent('please create an image of a beach')).toBe(true);
  });

  /**
   * 2026-11-10 两例真机报障的回归锁（会话 23f81336 / f0def795）：手选模型被
   * 媒体轮判据悄悄换掉，用户看到「切换模型没生效」。两次都不是切换坏了，是
   * 同句共现判据把「不是要图」的句子判成了媒体轮。
   */
  test('否定语境里的媒体名词不算生成请求（2026-11-10 报障 f0def795）', () => {
    // 原文：用户明确拒绝生图，判据却因此把她判进媒体轮。
    expect(hasMediaGenerationIntent(
      '请直接在当前对话中画一个用户登录流程图，不要生成文件，也不要调用图片生成模型。',
    )).toBe(false);
    expect(hasMediaGenerationIntent('帮我写个说明，不需要配图')).toBe(false);
    expect(hasMediaGenerationIntent('生成代码就行，别生成图片')).toBe(false);
  });

  test('要的是文字成品时不算生成请求（2026-11-10 报障 23f81336）', () => {
    // 原文：交付物是「提示词」，不是视频。
    expect(hasMediaGenerationIntent('帮我生成两只小狗对话的视频的提示词')).toBe(false);
    expect(hasMediaGenerationIntent('帮我生成海报的文案')).toBe(false);
    // 定语之后仍是真请求，不能被一起豁免。
    expect(hasMediaGenerationIntent('生成一张图片作为文章配图')).toBe(true);
  });

  test('图示类交付物不算媒体轮（流程图/架构图/mermaid 都是文本）', () => {
    expect(hasMediaGenerationIntent('画一个系统架构图')).toBe(false);
    expect(hasMediaGenerationIntent('帮我画个思维导图')).toBe(false);
    expect(hasMediaGenerationIntent('做个用户登录流程图')).toBe(false);
    // 图示与真媒体请求同句时，真请求照常命中。
    expect(hasMediaGenerationIntent('画一个流程图，再生成一张配图海报')).toBe(true);
  });
});