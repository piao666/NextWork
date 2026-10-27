import { describe, expect, test } from 'vitest';

import { type DistillationFile, DistillationStatus } from '../../shared/agentDistillation/contracts';
import { distillationMessages } from '../../shared/agentDistillation/messages';
import { distillationFileSummary } from './distillationPresentation';

const file: DistillationFile = { id: 'file-1.md', name: 'rules.md', note: '', size: 788, hash: 'hash', blockCount: 11, unitCount: 5, acceptedCount: 5 };

describe('distillation file result labels', () => {
  for (const language of ['zh', 'en'] as const) {
    const messages = distillationMessages[language];
    const translate = (key: string) => messages[key as keyof typeof messages];
    test(`${language}: only successful publication is labeled applied`, () => {
      for (const status of Object.values(DistillationStatus)) {
        const result = distillationFileSummary(file, status, translate);
        const key = status === DistillationStatus.Succeeded ? 'distillation.applied' : 'distillation.prepared';
        expect(result).toBe(`5 ${messages['distillation.units']} / 5 ${messages[key]}`);
      }
    });
    test(`${language}: distinguishes parsing from unfinished extraction`, () => {
      expect(distillationFileSummary({ ...file, unitCount: undefined }, DistillationStatus.Running, translate)).toBe(messages['distillation.parsed']);
      expect(distillationFileSummary({ ...file, unitCount: undefined, blockCount: undefined }, DistillationStatus.Running, translate)).toBe(messages['distillation.stage.parse']);
      expect(distillationFileSummary({ ...file, unitCount: undefined, extractionComplete: true }, DistillationStatus.Failed, translate)).toBe(messages['distillation.extractedPendingValidation']);
    });
  }
});
