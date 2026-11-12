import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

import { setLanguage, t } from './i18n';

// [W1-4 回归锚点] coworkErrorRuntimeReloaded 的中文文案在 main 与 renderer 两份
// i18n 表里必须一字不差：main 的 t() 缺词条会落 key 字面量 → 错误条不弹（文件
// 头注释的 ⚠️）。2026-11-11 起文案并列「或系统刚从睡眠唤醒」成因（1111 诊断包
// 04:26 实锤 host-thaw 也会世代翻转杀轮）。renderer/services/i18n.ts 引渲染层
// 依赖无法在 vitest 里 import，用源码文本抽取比对（先例：v20260801Upgrade
// Decisions.test.ts）。
const rendererSource = fs.readFileSync(
  path.resolve('src/renderer/services/i18n.ts'),
  'utf8',
);

function extractRendererCopies(): string[] {
  const matches = [...rendererSource.matchAll(/coworkErrorRuntimeReloaded:\s*'([^']+)'/gs)];
  return matches.map(match => match[1]);
}

describe('coworkErrorRuntimeReloaded copy parity (W1-4, 2026-11-11)', () => {
  test('renderer source exposes both zh and en copies', () => {
    const copies = extractRendererCopies();
    expect(copies.length).toBe(2);
  });

  test('main t() resolves the zh copy (missing entry would fall back to the key literal)', () => {
    setLanguage('zh');
    const rendered = t('coworkErrorRuntimeReloaded');
    expect(rendered).not.toBe('coworkErrorRuntimeReloaded');
    expect(rendered).toContain('或系统刚从睡眠唤醒');
    // 语义红线：自愈语义不能被顺手改没（isSelfHealingCronRunError 挂起 cron 失败
    // 的判据压在这层语义上）
    expect(rendered).toContain('稍后会自动重试，无需操作');
  });

  test('main zh copy is byte-identical to the renderer zh copy', () => {
    const rendererCopies = extractRendererCopies();
    setLanguage('zh');
    expect(t('coworkErrorRuntimeReloaded')).toBe(rendererCopies[0]);
  });

  test('main en copy is byte-identical to the renderer en copy', () => {
    const rendererCopies = extractRendererCopies();
    setLanguage('en');
    expect(t('coworkErrorRuntimeReloaded')).toBe(rendererCopies[1]);
    expect(rendererCopies[1]).toContain('system woke from sleep');
  });
});
