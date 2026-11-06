/**
 * 知识提取能力接口（开发方案 §5.2/§8/§14.2）。
 *
 * 把「从解析后的文档提取结构化事实」抽象为可插拔能力：
 * - 协调器只依赖 KnowledgeExtractor 接口，不感知具体算法；
 * - 调用方通过 request.mode 选择提取方式（rules/model/hybrid）；
 * - 算法优化/替换时以新实现接入（或测试注入替身），链路其余部分不变。
 *
 * 实现纪律：
 * - 接口为 async：model/hybrid 模式需要网络调用（当前 rules 实现内部为纯函数）；
 * - 未实现的 mode 必须降级 rules，且结果的 extractionMode 如实标注 rules
 *   （不许虚标 model/hybrid，与 §18 诚实降级一致）；
 * - 任何提取出的事实必须绑定原文证据（claims[].evidence），
 *   供裁决器做 §8.3 双边证据兜底。
 */

import {
  type KnowledgeExtractionMode,
  KnowledgeExtractionMode as Mode,
  type LocalDocumentKnowledge,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import { extractDocumentKnowledge } from './localKnowledgeExtractor';

/** 提取请求：解析后的文档 + 提取方式。 */
export interface KnowledgeExtractRequest {
  document: LocalParsedDocument;

  /**
   * 提取方式，缺省 rules：
   * - rules：纯规则词典提取（当前唯一实现）；
   * - model：大模型结构化提取（未实现，降级 rules）；
   * - hybrid：规则 + 模型合并输出（未实现，降级 rules）。
   */
  mode?: KnowledgeExtractionMode;
}

/** 知识提取能力接口：解析后文档 → 结构化知识（事实 + 证据 + 摘要 + 关键词 + 实体）。 */
export interface KnowledgeExtractor {
  extract(request: KnowledgeExtractRequest): Promise<LocalDocumentKnowledge>;
}

const LOG_TAG = '[KnowledgeExtractor]';

/**
 * 规则提取器（rules 模式默认实现）。
 *
 * model/hybrid 尚未接入：收到这两种 mode 时降级为规则结果，
 * 并以 console.warn 提示降级（extractionMode 仍如实标注 rules）。
 */
export class RuleKnowledgeExtractor implements KnowledgeExtractor {
  async extract(request: KnowledgeExtractRequest): Promise<LocalDocumentKnowledge> {
    const mode = request.mode ?? Mode.Rules;
    if (mode !== Mode.Rules) {
      console.warn(`${LOG_TAG} extraction mode "${mode}" not implemented, falling back to rules`);
    }
    // extractDocumentKnowledge 自身 extractionMode 恒为 rules，
    // 降级场景下不会虚标 model/hybrid。
    return extractDocumentKnowledge(request.document);
  }
}
