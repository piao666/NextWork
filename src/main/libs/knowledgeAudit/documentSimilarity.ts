/**
 * 文档级相似度（本地 RAG-lite 表示）。
 *
 * 冲突检测真正需要的不是「标题像不像」，而是「两篇文档是不是在讲同一份东西」。
 * 这里用已经抽取出来的知识做文档表示，不额外调用模型、不依赖向量库：
 *
 * - summary：文档摘要；
 * - keywords：抽取阶段给出的关键词（加权，避免被摘要长文本淹没）；
 * - claims：结构化事实的 subject/predicate/value。
 *
 * 用字符 bigram 的「包含度 + Jaccard」混合打分：
 * - 包含度对「摘要 vs 全文」友好（短的一篇被长的一篇覆盖）；
 * - Jaccard 抑制只共享少量模板句的无关文档。
 *
 * 该接口与向量相似度同形：后续接入 embedding / 向量库时，只需替换
 * `documentSimilarity` 的实现或在其前面加一层缓存，不影响调用方。
 */

import type { LocalKnowledgeClaim } from '../../../shared/knowledgeAudit/constants';
import { normalizeClaimText } from './claimSemantics';

export interface DocumentSimilarityInput {
  summary?: string;
  keywords?: string[];
  claims?: Array<Pick<LocalKnowledgeClaim, 'subject' | 'predicate' | 'value' | 'unit'>>;
}

/** 文档相似度阈值：高于它视为「同一份逻辑文档」的候选。 */
export const DOCUMENT_SIMILARITY_THRESHOLD = 0.6;

const normalizeForBigrams = (text: string): string =>
  normalizeClaimText(text).replace(/[^\p{L}\p{N}]+/gu, '');

const bigramsOf = (text: string): Set<string> => {
  const normalized = normalizeForBigrams(text);
  const grams = new Set<string>();
  for (let index = 0; index + 2 <= normalized.length; index += 1) {
    grams.add(normalized.slice(index, index + 2));
  }
  return grams;
};

/** 文档签名：摘要 + 加权关键词 + 结构化事实。 */
export function documentSignature(input: DocumentSimilarityInput): Set<string> {
  const parts: string[] = [];
  if (input.summary) parts.push(input.summary);
  for (const keyword of input.keywords ?? []) {
    // 关键词重复三次，权重高于摘要里的普通片段。
    parts.push(keyword, keyword, keyword);
  }
  for (const claim of input.claims ?? []) {
    parts.push(`${claim.subject}${claim.predicate}${claim.value ?? ''}${claim.unit ?? ''}`);
  }
  return bigramsOf(parts.join(' '));
}

/**
 * 两篇文档签名的相似度（0~1）；任一方没有可用表示时返回 0。
 *
 * 签名与比较拆开：比较阶段会对同一篇文档与多个对侧配对，调用方可以按文档
 * 缓存 `documentSignature` 的结果，避免每对重建签名（大批次 × 历史库时是
 * 主进程同步 CPU 的主要开销）。
 */
export function similarityOfSignatures(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const gram of left) {
    if (right.has(gram)) intersection += 1;
  }
  const containment = intersection / Math.min(left.size, right.size);
  const jaccard = intersection / (left.size + right.size - intersection);
  return 0.7 * containment + 0.3 * jaccard;
}

/** 两篇文档的相似度（0~1）；任一方没有可用表示时返回 0。 */
export function documentSimilarity(a: DocumentSimilarityInput, b: DocumentSimilarityInput): number {
  return similarityOfSignatures(documentSignature(a), documentSignature(b));
}
