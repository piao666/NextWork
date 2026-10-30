import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { validDate } from '../v13/rendering';

export const defaultCollaborationHeading = '## 默认协作建议';
const factSections = {
  '## 基本档案': 'basic', '## 沟通偏好': 'comm', '## 工作背景': 'context',
  '## 关键关系人': 'rel', '## 进行中的事项': 'active', '## 禁忌与雷区': 'avoid',
} as const;

export function validateV140User(text: string, user: ExtractionV13['user']): void {
  const observed = user.observed?.value;
  const hasFacts = Object.values(factSections).some(key => user[key].length > 0);
  if (hasFacts && (!observed || !validDate(observed))) throw new Error('Missing valid observation date for user facts');
  for (const section of text.split(/(?=^## )/m)) {
    const heading = section.split('\n')[0];
    const metadata = [...section.matchAll(/<!--\s*observed:\s*(.*?)\s*\|\s*status:\s*(.*?)\s*-->/g)];
    if (heading === defaultCollaborationHeading) {
      if (metadata.length) throw new Error('Default collaboration suggestions are not observed user facts');
      continue;
    }
    const field = factSections[heading as keyof typeof factSections];
    const bullets = section.match(/^- /gm) ?? [];
    if (bullets.length && (!field || !user[field].length)) throw new Error('Rendered user facts have no confirmed source section');
    if (bullets.length !== metadata.length || metadata.some(match => match[1] !== observed || match[2] !== 'active')) {
      throw new Error('Invalid user observation metadata');
    }
  }
}
