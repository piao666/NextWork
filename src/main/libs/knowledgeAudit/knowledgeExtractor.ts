/**
 * 知识提取能力接口（开发方案 §5.2/§8/§14.2）。
 *
 * 把「从解析后的文档提取结构化事实」抽象为可插拔能力：
 * - 协调器只依赖 KnowledgeExtractor 接口，不感知具体算法；
 * - 调用方通过 request.mode 选择提取方式（rules/model/hybrid）；
 * - 算法优化/替换时以新实现接入（或测试注入替身），链路其余部分不变。
 *
 * 实现纪律：
 * - 接口为 async：model/hybrid 模式需要网络调用（rules 实现内部为纯函数）；
 * - 未实现的 mode 必须降级 rules，且结果的 extractionMode 如实标注 rules
 *   （不许虚标 model/hybrid，与 §18 诚实降级一致）；
 * - 任何提取出的事实必须绑定原文证据（claims[].evidence），
 *   供裁决器做 §8.3 双边证据兜底。
 *
 * 默认提取器（ModelKnowledgeExtractor）默认走 model 模式：模型不可用/超时/
 * 返回非 JSON 时自动降级规则，extractionMode 如实标注。需要更高召回时用
 * hybrid 模式，把规则与模型事实合并去重（算法优化 §4）。
 */

import {
  type KnowledgeExtractionMode,
  KnowledgeExtractionMode as Mode,
  type LocalDocumentKnowledge,
  type LocalKnowledgeClaim,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import type { KnowledgeExtractionModelClient } from './knowledgeExtractionModelClient';
import { extractDocumentKnowledge } from './localKnowledgeExtractor';

/** 提取请求：解析后的文档 + 提取方式。 */
export interface KnowledgeExtractRequest {
  document: LocalParsedDocument;

  /**
   * 提取方式，缺省按实现而定：
   * - rules：纯规则词典提取；
   * - model：大模型结构化提取（ModelKnowledgeExtractor 的默认模式）；
   * - hybrid：规则 + 模型合并输出。
   */
  mode?: KnowledgeExtractionMode;
}

/** 知识提取能力接口：解析后文档 → 结构化知识（事实 + 证据 + 摘要 + 关键词 + 实体）。 */
export interface KnowledgeExtractor {
  extract(request: KnowledgeExtractRequest): Promise<LocalDocumentKnowledge>;
}

const LOG_TAG = '[KnowledgeExtractor]';

/**
 * 规则提取器（rules 模式）。
 *
 * model/hybrid 未在此实现：收到这两种 mode 时降级为规则结果，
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

/** 模型提取器依赖。 */
export interface ModelKnowledgeExtractorDeps {
  /** 模型结构化提取客户端；null/缺省 = 无模型，所有模式降级规则。 */
  modelClient?: KnowledgeExtractionModelClient | null;
  /** 降级与规则侧的实现；缺省 RuleKnowledgeExtractor。 */
  fallback?: KnowledgeExtractor;
  /** 默认提取方式；缺省 model（模型为主，失败降级规则）。 */
  defaultMode?: KnowledgeExtractionMode;
}

/**
 * 模型提取器（model/hybrid 模式，默认实现）。
 *
 * - model：调用模型提取结构化知识；失败（客户端返回 null）→ 降级规则，
 *   结果 extractionMode 如实标注 rules；
 * - hybrid：规则 + 模型事实合并去重；模型失败 → 纯规则结果（标注 rules）；
 * - rules：直接走降级规则实现。
 *
 * 无论走哪条路径，结果都不虚标：只有模型确实产出时才标 model/hybrid。
 */
export class ModelKnowledgeExtractor implements KnowledgeExtractor {
  private readonly modelClient: KnowledgeExtractionModelClient | null;
  private readonly fallback: KnowledgeExtractor;
  private readonly defaultMode: KnowledgeExtractionMode;

  constructor(deps: ModelKnowledgeExtractorDeps = {}) {
    this.modelClient = deps.modelClient ?? null;
    this.fallback = deps.fallback ?? new RuleKnowledgeExtractor();
    this.defaultMode = deps.defaultMode ?? Mode.Model;
  }

  async extract(request: KnowledgeExtractRequest): Promise<LocalDocumentKnowledge> {
    const mode = request.mode ?? this.defaultMode;

    if (mode === Mode.Rules || !this.modelClient) {
      if (mode !== Mode.Rules && !this.modelClient) {
        console.warn(`${LOG_TAG} no extraction model configured, falling back to rules (mode "${mode}")`);
      }
      return this.fallback.extract({ document: request.document, mode: Mode.Rules });
    }

    let modelResult: Awaited<ReturnType<KnowledgeExtractionModelClient['extract']>> = null;
    try {
      modelResult = await this.modelClient.extract(request.document);
    } catch (error) {
      // 提取客户端约定「永不 reject」，但注入实现/未来改动可能抛错：绝不让它冒泡打断整条审计，
      // 降级规则并如实标注（§18 诚实降级）。
      console.warn(`${LOG_TAG} model extraction threw, falling back to rules`, error);
    }
    if (!modelResult) {
      // 模型不可用/超时/非 JSON → 保留规则结果（§18 降级），如实标注 rules。
      console.warn(`${LOG_TAG} model extraction unavailable, falling back to rules (mode "${mode}")`);
      return this.fallback.extract({ document: request.document, mode: Mode.Rules });
    }

    const base: LocalDocumentKnowledge = {
      fileId: request.document.fileId,
      summary: modelResult.summary,
      keywords: modelResult.keywords,
      entities: modelResult.entities,
      claims: modelResult.claims,
      extractionMode: Mode.Model,
      extractionConfidence: modelResult.extractionConfidence,
      extractedAt: Date.now(),
    };

    // 模型偶发返回合法 JSON 但 0 条事实（慢响应/空结果），不能把一篇有内容
    // 的文档当成「无可比事实」。规则提取能补出事实时按 hybrid 合并，如实标注。
    if (base.claims.length === 0) {
      const ruleKnowledge = await this.fallback.extract({
        document: request.document,
        mode: Mode.Rules,
      });
      if (ruleKnowledge.claims.length > 0) {
        console.warn(`${LOG_TAG} model returned no claims, using rule claims instead (mode "${mode}")`);
        return {
          ...base,
          summary: base.summary || ruleKnowledge.summary,
          keywords: base.keywords.length > 0 ? base.keywords : ruleKnowledge.keywords,
          entities: base.entities.length > 0 ? base.entities : ruleKnowledge.entities,
          claims: ruleKnowledge.claims,
          extractionMode: Mode.Hybrid,
          extractionConfidence: Math.max(base.extractionConfidence, ruleKnowledge.extractionConfidence),
        };
      }
    }

    if (mode !== Mode.Hybrid) return base;

    // hybrid：规则与模型事实合并去重（规则在前，模型补召回），摘要/关键词/实体
    // 以模型为主、规则兜底，extractionMode 标注 hybrid。
    const ruleKnowledge = await this.fallback.extract({
      document: request.document,
      mode: Mode.Rules,
    });
    const claims = mergeClaims(ruleKnowledge.claims, modelResult.claims);
    return {
      ...base,
      summary: base.summary || ruleKnowledge.summary,
      keywords: base.keywords.length > 0 ? base.keywords : ruleKnowledge.keywords,
      entities: base.entities.length > 0 ? base.entities : ruleKnowledge.entities,
      claims,
      extractionMode: Mode.Hybrid,
      extractionConfidence: Math.max(base.extractionConfidence, ruleKnowledge.extractionConfidence),
    };
  }
}

/** 事实去重键：主体 + 属性 + 范围 + 值（与规则提取器口径一致）。 */
function claimKeyOf(claim: LocalKnowledgeClaim): string {
  return [
    claim.subject.trim().toLowerCase(),
    claim.predicate.trim().toLowerCase(),
    (claim.scope ?? []).slice().sort().join(','),
    String(claim.value),
  ].join('|');
}

/**
 * 合并规则与模型事实：同键合并证据（模型事实补充新的证据），保留先出现的
 * 事实（规则在前，裁决时置信度口径不变）。
 */
function mergeClaims(
  ruleClaims: LocalKnowledgeClaim[],
  modelClaims: LocalKnowledgeClaim[],
): LocalKnowledgeClaim[] {
  const merged = new Map<string, LocalKnowledgeClaim>();
  for (const claim of ruleClaims) {
    merged.set(claimKeyOf(claim), claim);
  }
  for (const claim of modelClaims) {
    const key = claimKeyOf(claim);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, claim);
      continue;
    }
    const seen = new Set(existing.evidence.map((ev) => ev.text));
    for (const ev of claim.evidence) {
      if (!seen.has(ev.text)) {
        existing.evidence.push(ev);
        seen.add(ev.text);
      }
    }
  }
  return Array.from(merged.values());
}
