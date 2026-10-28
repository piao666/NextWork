import { describe, expect, test } from 'vitest';

import { EvidenceSource } from '../../../shared/agentDistillation/v13';
import { type EvidenceInput, evidenceQuotes, evidenceSources, validateExtractionEvidence } from './evidence';

const sources: EvidenceInput[] = [
  { label: '规则.md§paragraph 4', text: '先核对订单；不得索取银行卡密码。', src: EvidenceSource.Doc },
  { label: '希望帮你做什么', text: '不采集无关个人信息。', src: EvidenceSource.Form },
  { label: '规则.md§paragraph 9', text: '质量争议必须转人工。', src: EvidenceSource.Doc },
];

describe('grounded evidence delimiter compatibility', () => {
  test.each(['｜另见：', '｜', '|', '|另见：', '｜另见:'])('recognizes %s only between known labels and literal quotes', separator => {
    const evidence = `规则.md§paragraph 4：不得索取银行卡密码。${separator}希望帮你做什么：不采集无关个人信息。${separator}规则.md§paragraph 9：质量争议必须转人工。`;
    expect(evidenceSources(evidence, sources)).toEqual(sources);
    expect(evidenceQuotes(evidence, sources).map(item => item.quote)).toEqual(['不得索取银行卡密码。', '不采集无关个人信息。', '质量争议必须转人工。']);
  });

  test('does not alter quotes, accept invented labels or silently ignore invalid evidence fragments', () => {
    expect(() => evidenceSources('规则.md§paragraph 4：允许索取银行卡密码。｜希望帮你做什么：不采集无关个人信息。', sources)).toThrow();
    expect(() => evidenceSources('规则.md§paragraph 4：不得索取银行卡密码。｜未知规则：无需核对', sources)).toThrow();
    expect(() => evidenceSources('规则.md§paragraph 4：｜希望帮你做什么：不采集无关个人信息。', sources)).toThrow();
    expect(() => evidenceSources('规则.md§paragraph 4：不得索取银行卡密码。｜', sources)).toThrow();
  });

  test('preserves a literal delimiter inside an original quote instead of splitting it into citations', () => {
    const source = { label: '格式规范', text: '甲｜希望帮你做什么：乙', src: EvidenceSource.Doc };
    expect(evidenceQuotes(`格式规范：${source.text}`, [...sources, source])).toEqual([{ source, quote: source.text }]);
  });

  test('still enforces account isolation and first-source attribution with alternate delimiters', () => {
    const account = { label: '账号信息', text: '称呼=测试用户', src: EvidenceSource.Account };
    const combined = [...sources, account];
    expect(() => validateExtractionEvidence({ agents: { rule: { value: '不得索取银行卡密码', src: EvidenceSource.Doc,
      evidence: '规则.md§paragraph 4：不得索取银行卡密码。｜账号信息：称呼=测试用户' } } }, combined)).toThrow('Account evidence');
    expect(() => validateExtractionEvidence({ rule: { value: '不采集无关个人信息', src: EvidenceSource.Doc,
      evidence: '希望帮你做什么：不采集无关个人信息。|规则.md§paragraph 4：不得索取银行卡密码。' } }, combined)).toThrow('source mismatch');
  });
});
