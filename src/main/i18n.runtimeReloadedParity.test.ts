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
//
// [2026-12-02 用户拍板] 「稍后会自动重试，无需操作」已删：没有自动重试认领这类
// 失败，出路是 warning 上的「重试」。下面同时锁「不许再承诺自动重试」。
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
    // 语义红线（2026-12-02 用户拍板翻转）：文案**不许再承诺自动重试**。旧句
    // 「稍后会自动重试，无需操作」是空头支票 —— 诊断包 71b61898（学习总结）
    // 日志原话「NO auto-retry hook claims this failure
    // (errorKey=coworkErrorRuntimeReloaded)」，这类失败没有任何自动重试认领。
    // 用户原话「因为我们有重试按钮，报错了用户自己重试就行了」：出路是指向
    // warning 上那颗恒带的「重试」。
    expect(rendered).not.toContain('自动重试');
    expect(rendered).not.toContain('无需操作');
    expect(rendered).toContain('请点击重试');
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
    // 英文同样不许承诺自动重试（与中文那条红线同源）。
    expect(rendererCopies[1]).not.toMatch(/retry automatically|no action needed/i);
    expect(rendererCopies[1]).toContain('Retry');
  });
});
