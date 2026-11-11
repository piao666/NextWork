import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

describe('long-material distillation progress appearance', () => {
  const component = readFileSync(path.resolve('src/renderer/components/agent/DistillationProgressDialog.tsx'), 'utf8');
  const styles = readFileSync(path.resolve('src/renderer/components/agent/distillationStates.css'), 'utf8');

  test('uses live character and batch values only for long-material jobs', () => {
    expect(component).toContain("i18nService.t('distillation.longMaterialProgress')");
    expect(component).toContain(".replace('{characters}', formatLongMaterialCharacters(longMaterial.sourceCharacters, language))");
    expect(component).toContain(".replace('{batch}', String(getLongMaterialCurrentBatch(longMaterial)))");
    expect(component).toContain("longMaterial ? 'distillation.copy.background.subtitle' : `distillation.copy.${copy}.subtitle`");
  });

  test('keeps the short-material classes and scopes the new title treatment to long material', () => {
    expect(component).toContain("background ? 'distillation-state-background' : 'distillation-state-waiting'");
    expect(component).toContain("longMaterial ? ' distillation-state-long-material' : ''");
    expect(styles).toContain('.distillation-state-long-material .distillation-state-title');
    expect(styles).toContain('text-overflow: ellipsis');
    expect(styles).toContain('white-space: nowrap');
  });
});
