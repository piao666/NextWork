import { describe, expect, test, vi } from 'vitest';

import { ExtractionKey } from '../../../shared/agentDistillation/v13';
import { compactEvidenceCatalog, extractionSchemaForRequest, reconciliationSchemaForRequest } from './extractionRequest';
import { leaf, makeExtraction } from './fixtures.test.helpers';
import { runInPairs } from './model';
import { removeExactDuplicates } from './normalization';
import { v13Prompts } from './prompts';

describe('distillation scheduling and exact normalization', () => {
  test('keeps all conflict kinds and safety constraints without unrelated extraction schemas', () => {
    const compact = reconciliationSchemaForRequest(v13Prompts.schema);
    expect(compact.length).toBeLessThan(v13Prompts.schema.length * 0.3);
    expect(compact).toContain('### conflicts');
    expect(compact).toContain('contradiction');
    expect(compact).toContain('dangling_ref');
    expect(compact).toContain('uncovered_task');
    expect(compact).toContain('## 6. 通用约束');
    for (const key of Object.values(ExtractionKey)) expect(compact).not.toContain(`### ${key}（`);
    const custom = `${v13Prompts.schema}\nAdditional schema rule`;
    expect(reconciliationSchemaForRequest(custom)).toBe(custom);
  });

  test('projects only the requested schema while preserving shared safety rules and custom schemas', () => {
    for (const key of Object.values(ExtractionKey)) {
      const compact = extractionSchemaForRequest(v13Prompts.schema, key);
      expect(compact.length).toBeLessThan(v13Prompts.schema.length * 0.6);
      expect(compact).toContain(`### ${key}（`);
      for (const other of Object.values(ExtractionKey).filter(other => other !== key)) expect(compact).not.toContain(`### ${other}（`);
      expect(compact).toContain('evidence 必须是原文摘录，不得改写');
      expect(compact).toContain('两条确实不能同时成立');
      expect(compact).toContain('## 6. 通用约束');
      expect(compact).not.toContain('### conflicts');
      expect(compact).not.toContain('## 5. 调用顺序');
    }
    const custom = `${v13Prompts.schema}\nCustom provider-specific rule`;
    expect(extractionSchemaForRequest(custom, ExtractionKey.Skills)).toBe(custom);
  });

  test('deduplicates the source directory without mutating evidence texts', () => {
    const sources = [{ label: '任务安排', src: 'form', text: '不得真实退款' }, { label: '任务安排', src: 'form', text: '不得承诺已审批' }];
    expect(compactEvidenceCatalog(sources)).toEqual([{ label: '任务安排', src: 'form' }]);
    expect(sources.map(item => item.text)).toEqual(['不得真实退款', '不得承诺已审批']);
  });

  test('starts the next request when either slot frees instead of waiting for the slow pair', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const started: number[] = [];
    const running = runInPairs([0, 1, 2, 3], async item => {
      started.push(item);
      if (item === 0) await blocked;
    });
    await vi.waitFor(() => expect(started).toEqual([0, 1, 2, 3]));
    release();
    await running;
  });

  test('drains in-flight requests but does not start queued requests after failure', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const started: number[] = [];
    const running = runInPairs([0, 1, 2], async item => {
      started.push(item);
      if (item === 0) await blocked;
      else throw new Error('failed');
    });
    const assertion = expect(running).rejects.toThrow('failed');
    await vi.waitFor(() => expect(started).toEqual([0, 1]));
    release();
    await assertion;
  });

  test('only removes exactly equivalent evidence records, never same-text different sources', () => {
    const original = makeExtraction();
    const item = leaf('禁止真实退款');
    const otherSource = { ...item, evidence: '另一份资料：禁止真实退款' };
    original.agents.rules.must_not = [item, { confidence: item.confidence, evidence: item.evidence, src: item.src, value: item.value }, otherSource];
    const result = removeExactDuplicates(original);
    expect(result.agents.rules.must_not).toEqual([item, otherSource]);
    expect(original.agents.rules.must_not).toHaveLength(3);
  });
});
