import { EvidenceSource, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { emptyUser } from './rendering';

export const fixtureName = '售后助理';
export const fixtureGoal = '核对售后材料';
export const fixturePlan = '售后核对；收到售后请求；核对材料完整性；交付核对结果；输出核对结果';
export const leaf = (value: string, label = '任务安排', src: typeof EvidenceSource[keyof typeof EvidenceSource] = EvidenceSource.Form) => ({ value, evidence: `${label}：${value}`, src, confidence: 'high' as const });

export function makeExtraction(observed = '2026-10-26'): ExtractionV13 {
  return {
    identity: { name: leaf(fixtureName, '数字分身名称'), creature: null, vibe: null, emoji: null, avatar: null },
    soul: { core_truths: [], boundaries: [], vibe: { tone: null, good_examples: [], bad_examples: [] } },
    user: { observed: leaf(observed, '观察日期', EvidenceSource.Platform), basic: [], comm: [], context: [], rel: [], active: [], avoid: [] },
    agents: {
      mission: { responsible: leaf(fixtureGoal, '希望帮你做什么'), excluded: null, tasks: [{ skill_id: 'skill-01', name: '售后核对' }] },
      routing: [{ when: leaf('收到售后请求'), skill_id: 'skill-01', priority: null }], fallback: null,
      rules: { must: [], should: [], must_not: [] }, tools: [], memory: null, output: { format: null, naming: null, signature: null }, escalate: [],
    },
    skills: [{ id: 'skill-01', name: leaf('售后核对'), description: leaf('收到售后请求'), scope: { applies: leaf('收到售后请求'), excludes: null }, inputs: [],
      steps: [{ no: 1, action: '核对材料完整性', evidence: '任务安排：核对材料完整性', confidence: 'high' }], done_criteria: [], outputs: [leaf('输出核对结果')], notes: [], assets: [], cross_task_candidates: [] }],
  };
}

export const profileOutputs = {
  identity: `# IDENTITY.md - Who Am I?\n\n- **Name:** ${fixtureName}`,
  soul: '# SOUL.md - Who You Are\n\n## Core Truths\n\n准确优先。\n\n## Boundaries\n\n保留不确定性。\n\n## Vibe\n\n直接、克制。\n\n## Continuity\n\n保持设定连续。',
  user: emptyUser,
  agents: '# AGENTS.md - Your Workspace\n\n## 使命与职责范围\n\n- [A-MISSION-01] 负责：核对售后材料\n- [A-MISSION-02] 主要任务：售后核对\n- [A-MISSION-03] 不负责：(暂无)\n\n## 任务路由\n\n- [A-WF-01] 收到售后请求时使用「售后核对」。\n\n## 规则\n\n### 必须(MUST)\n\n- [A-RULE-01] 技能说明与本手册冲突时,以本手册为准。\n\n### 应该(SHOULD)\n\n- [A-RULE-02] (暂无)\n\n### 禁止(MUST NOT)\n\n- [A-RULE-03] (暂无)\n\n## Tools\n\n- [A-TOOL-01] (暂无)\n\n## 记忆使用\n\n- [A-MEM-01] (暂无)\n\n## 输出规范\n\n- [A-OUT-01] (暂无)\n- [A-OUT-02] (暂无)\n- [A-OUT-03] (暂无)\n\n## 升级与求助\n\n- [A-ESC-01] (暂无)',
};
export const skillOutput = '<!-- file: skills/after-sales/SKILL.md -->\n---\nname: 售后核对\ndescription: 收到售后请求时使用\n---\n\n# 售后核对\n\n## 适用范围\n\n收到售后请求\n\n## 输入\n\n(暂无)\n\n## 执行步骤\n\n1. 核对材料完整性\n\n## 完成标准\n\n(暂无)\n\n## 输出\n\n- 输出核对结果\n\n## 注意事项\n\n(暂无)\n\n## 附件说明\n\n(暂无)';
