import crypto from 'node:crypto';

import { type DistillationInput, distillationInputSchema, type DistillationPlan, ExperienceTarget, type ExperienceUnit } from '../../shared/agentDistillation/contracts';
import type { Agent } from '../coworkStore';

export function makeInput(updates: Partial<DistillationInput> = {}): DistillationInput {
  return distillationInputSchema.parse({ requestId: crypto.randomUUID(), name: '售后助理', goal: '核对售后材料，超过7天必须人工审批', ...updates });
}

export function makePlan(): DistillationPlan {
  return {
    mission: '核对售后材料', exclusions: ['不代用户作出审批决定'], rules: ['超过7天必须人工审批'], escalations: ['材料不全时请用户补充'],
    tasks: [{ name: '核对售后', trigger: '收到售后核对请求', exclusions: '审批决定', inputs: ['用户提供的材料'],
      steps: ['核对材料是否完整', '按已确认规则处理', '交付核对结果'], outputs: ['核对结果及未知事项'],
      checks: ['材料来源可追溯', '未擅自作出审批决定', '未知信息已标记'], cautions: ['不得推导7天内自动通过'] }],
  };
}

export function makeUnit(updates: Partial<ExperienceUnit> = {}): ExperienceUnit {
  return { id: 'experience-1', key: '售后审批范围', text: '超过7天必须人工审批', target: ExperienceTarget.Rule,
    taskIndex: 0, effectiveFrom: null, blockId: 'block-1', quote: '超过7天必须人工审批',
    sources: [{ fileId: 'file-1.md', fileName: '规范.md', locator: 'paragraph 1', quote: '超过7天必须人工审批' }], ...updates };
}

export function makeAgent(updates: Partial<Agent> = {}): Agent {
  return { id: 'twin-test', name: '售后助理', description: '核对售后材料', systemPrompt: '', identity: '', model: '', icon: '',
    workingDirectory: '', skillIds: [], enabled: true, isDefault: false, source: 'custom', presetId: '', createdAt: 0, updatedAt: 0, ...updates };
}
