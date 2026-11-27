import { describe, expect, test } from 'vitest';

import type { LocalKnowledgeClaim } from '../../../shared/knowledgeAudit/constants';
import {
  DOCUMENT_SIMILARITY_THRESHOLD,
  documentSignature,
  documentSimilarity,
  similarityOfSignatures,
} from './documentSimilarity';

const claim = (subject: string, predicate: string, value: string | number, unit?: string) => ({
  subject,
  predicate,
  value,
  unit,
}) as Pick<LocalKnowledgeClaim, 'subject' | 'predicate' | 'value' | 'unit'>;

describe('documentSimilarity', () => {
  test('similarityOfSignatures matches documentSimilarity for the same inputs', () => {
    // 比较阶段按文档缓存签名后走 similarityOfSignatures；两条路径必须同值。
    const a = { summary: '接口超时规范', keywords: ['超时'], claims: [claim('接口', '超时时间', 60, '秒')] };
    const b = { summary: '接口超时规范（详细版）', keywords: ['超时'], claims: [claim('接口', '超时时间', 90, '秒')] };
    expect(similarityOfSignatures(documentSignature(a), documentSignature(b)))
      .toBe(documentSimilarity(a, b));
  });

  test('identical knowledge is fully similar', () => {
    const doc = {
      summary: 'WorkBuddy 上下文压缩机制：达到阈值后自动压缩上下文，保留最近消息。',
      keywords: ['WorkBuddy', '上下文压缩', '压缩阈值'],
      claims: [
        claim('上下文压缩', '压缩阈值', 80, '%'),
        claim('上下文压缩', '保留最近消息数', 20, '条'),
      ],
    };
    expect(documentSimilarity(doc, doc)).toBe(1);
  });

  test('same-topic detail variants score above the threshold', () => {
    const slim = {
      summary: 'WorkBuddy 上下文压缩机制：达到 80% 触发压缩，保留最近 20 条消息。',
      keywords: ['WorkBuddy', '上下文压缩', '压缩阈值'],
      claims: [claim('上下文压缩', '压缩阈值', 80, '%')],
    };
    const detail = {
      summary: 'WorkBuddy 上下文压縮机制详细说明：上下文占用达到 75% 时触发压缩，保留最近 20 条消息。',
      keywords: ['WorkBuddy', '上下文压縮', '触发阈值'],
      claims: [claim('上下文压缩', '触发阈值', 75, '%')],
    };
    expect(documentSimilarity(slim, detail)).toBeGreaterThanOrEqual(DOCUMENT_SIMILARITY_THRESHOLD);
  });

  test('a summary is contained by its full version', () => {
    const summary = {
      summary: '项目实施方案：预算 100 万，周期 6 个月。',
      keywords: ['项目实施方案', '预算', '周期'],
      claims: [
        claim('方案', '预算', 100, '万'),
        claim('方案', '周期', 6, '月'),
      ],
    };
    const full = {
      summary: '项目实施方案：预算 100 万，周期 6 个月，负责人张三，分两期交付。',
      keywords: ['项目实施方案', '预算', '周期', '负责人', '分期'],
      claims: [
        claim('方案', '预算', 100, '万'),
        claim('方案', '周期', 6, '月'),
        claim('方案', '负责人', '张三'),
        claim('方案', '交付期数', 2, '期'),
      ],
    };
    expect(documentSimilarity(summary, full)).toBeGreaterThanOrEqual(DOCUMENT_SIMILARITY_THRESHOLD);
  });

  test('unrelated documents score below the threshold', () => {
    const travel = {
      summary: '员工差旅报销制度：一线城市住宿费上限每晚 600 元。',
      keywords: ['差旅', '报销', '住宿费'],
      claims: [claim('住宿费', '每晚上限', 600, '元')],
    };
    const network = {
      summary: '华东区网络设备采购清单：核心交换机 4 台，预算 32 万元。',
      keywords: ['采购', '交换机', '预算'],
      claims: [claim('核心交换机', '采购数量', 4, '台')],
    };
    expect(documentSimilarity(travel, network)).toBeLessThan(DOCUMENT_SIMILARITY_THRESHOLD);
  });

  test('empty representations score zero', () => {
    expect(documentSimilarity({}, { summary: '有内容' })).toBe(0);
  });
});
