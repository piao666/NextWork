/**
 * 媒体生成轮的驱动模型判定（2026-10-10）。
 *
 * 背景：用户在会话里手选了对话模型（session.modelOverride），然后发「生成一张
 * 粉色沙滩大海的图片」——那一轮由手选模型驱动，手选模型跑不了就整轮死，用户看到
 * 「当前模型配置暂不兼容，请切换模型后重试。」连图都没生成。
 *
 * 用户拍板：**媒体生成轮不该受手选的对话模型影响**，按系统默认（agent 默认模型）
 * 驱动；媒体后端模型照旧走 mediaSelection；忽略手选但**不写回**（不清
 * session.modelOverride、不改 agent 默认模型）。**普通对话仍严格尊重手选。**
 *
 * 判定口径：**只看本轮措辞**。
 *
 *   mediaGenerationTurn = hasMediaGenerationIntent(prompt)
 *
 * ## 为什么没有跨轮延续（当天加上又当天撤掉）
 *
 * 原设计额外带一枚跨轮标记（本会话上一轮是媒体轮 → 这一轮也算媒体轮），想覆盖
 * 「生成图 → 再大一点」这种不含"生成"措辞的追问，并且只带一轮。真机实测立刻
 * 翻车：用户手选 kimi-k3 发完生图，紧接着一句**「你好」**也被判成媒体轮、改由
 * agent 默认模型驱动 —— 消息底部的模型标签显示成 qwen3.6-flash，而模型胶囊还
 * 写着 kimi-k3。用户原话：「我选择了模型 kimi，为啥最后我说你好这块用的是
 * qwen？而不是 kimi？」。
 *
 * 判据（"上一轮是媒体轮"）与结论（"本轮是媒体轮"）之间隔了一次用户输入，靠它
 * 推断意图必然会误伤普通对话；而误伤的代价恰恰是最扎眼的那条 —— 用户明确选过的
 * 模型被系统悄悄换掉。所以这枚标记连同 `mediaFlowBySession` 一起删除，判定只认
 * 本轮的措辞。
 *
 * 已知代价（用户接受）：媒体追问轮（比如「再大一点」）不再中立化，仍由手选模型
 * 驱动；手选模型如果跑不了，那一轮会如实报错。真正生图/生视频的那一轮不受影响 ——
 * 措辞命中，照样走 agent 默认。
 *
 * ⚠️ 作用域纪律：`hasMediaGenerationIntent` 的措辞判据只该决定「这一轮走不走
 * 媒体生成」，不得用来决定媒体技能对模型是否可见（见 mediaGenerationPolicy.ts
 * `prefersPlatformMediaTools` 上方的纪律）。本模块不新增任何词条。
 */

import { hasMediaGenerationIntent } from './libs/agentEngine/mediaGenerationTurnInstruction';

/**
 * 本轮是不是媒体生成轮 —— true 时由 agent 默认模型驱动、忽略手选。
 *
 * 只认**本轮**措辞：跨轮延续已撤掉，理由见文件头。
 */
export const isMediaGenerationTurn = (prompt?: string): boolean =>
  hasMediaGenerationIntent(prompt);