import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { DistillationIpc } from '../../../shared/agentDistillation/contracts';
import { distillationMessages } from '../../../shared/agentDistillation/messages';
import { ExtractionKey } from '../../../shared/agentDistillation/v13';

describe('automatic distillation presentation', () => {
  test('does not render a manual decision panel or expose decision submission IPC', () => {
    const jobs = fs.readFileSync(path.resolve('src/renderer/components/agent/AgentDistillationJobs.tsx'), 'utf8');
    const preload = fs.readFileSync(path.resolve('src/main/preload.ts'), 'utf8');
    expect(jobs).not.toContain('DistillationReviewPanel');
    expect(jobs).not.toContain('distillation.review.');
    expect(preload).not.toContain('resolveReview');
    expect(Object.values(DistillationIpc).some(channel => channel.includes(':review:'))).toBe(false);
  });

  test('keeps the creation form free of the removed notice and provides bilingual automatic states', () => {
    const source = fs.readFileSync(path.resolve('src/renderer/components/agent/AgentDistillCreateModal.tsx'), 'utf8');
    expect(source).not.toContain("i18nService.t('distillation.privacy')");
    expect(source).toContain('<DigitalTwinModelSelector');
    for (const messages of Object.values(distillationMessages)) {
      expect(messages['distillation.stage.resolve']).toBeTruthy();
      expect(messages['distillation.error.unresolved_conflict']).toBeTruthy();
      expect(messages['distillation.pendingCapabilities']).toBeTruthy();
      expect(messages['distillation.warning.pending_capabilities']).toBeTruthy();
      for (const key of Object.values(ExtractionKey)) expect(messages[`distillation.extract.${key}`]).toBeTruthy();
      expect(messages['distillation.requestLimit']).toBeTruthy();
      expect(messages['distillation.timeoutTask']).toBeTruthy();
      expect(messages['distillation.draining']).toBeTruthy();
    }
  });
});
