import { describe, expect, test } from 'vitest';

import { isInternalMediaOmissionLine, stripInternalMediaOmissionLines } from './internalMediaOmission';

/** 客户机实报原文(诊断包 65654105,2026-11-21 12:51 那条 assistant 消息)。 */
const REPORTED_BODY = [
  '已验证：第 1、5 关实图正常，点击后小鱼 12→11，20 关穷举全部有解。',
  '',
  '[修改后的完整 render.js](/Users/limengke/Desktop/Y/正式版-render.js)',
  '[可直接打开的正式版预览](/Users/limengke/Desktop/Y/正式版.html)',
  '[第1关效果图](/Users/limengke/Desktop/Y/正式版-第1关.png)',
  '[第5关效果图](/Users/limengke/Desktop/Y/正式版-第5关.png)',
].join('\n');
const OMISSION_LINE = '[session:history] omitted image payload: missing data or mimeType';

describe('stripInternalMediaOmissionLines', () => {
  test('剥掉实报消息末尾的内部占位行,正文原样保留', () => {
    const out = stripInternalMediaOmissionLines(`${REPORTED_BODY}\n${OMISSION_LINE}\n${OMISSION_LINE}`);

    expect(out).toBe(REPORTED_BODY);
  });

  test('行中间位置的占位行同样剥掉', () => {
    const out = stripInternalMediaOmissionLines(`${REPORTED_BODY}\n${OMISSION_LINE}\n\n补充一句。`);

    expect(out).toBe(`${REPORTED_BODY}\n\n补充一句。`);
  });

  test('其它占位变体(empty / 自定义标签 / 大小写)一并剥掉', () => {
    const out = stripInternalMediaOmissionLines(
      [
        '正文',
        '[session:history] omitted empty image payload',
        '[browser:screenshot] omitted image payload: invalid base64',
        '[Codex Mirrored History] OMITTED IMAGE PAYLOAD: invalid inline image data',
      ].join('\n'),
    );

    expect(out).toBe('正文');
  });

  test('不碰正文里正常提到的同名字样(非整行)', () => {
    const text = '引擎会写 [session:history] omitted image payload 这样的标记，但不该显示。';
    expect(stripInternalMediaOmissionLines(text)).toBe(text);
  });

  test('不含 omitted 的文本零成本原样返回', () => {
    expect(stripInternalMediaOmissionLines(REPORTED_BODY)).toBe(REPORTED_BODY);
    expect(stripInternalMediaOmissionLines('')).toBe('');
  });

  test('剥空了退回原文,不能把整条回复吃没', () => {
    expect(stripInternalMediaOmissionLines(OMISSION_LINE)).toBe(OMISSION_LINE);
  });

  test('幂等', () => {
    const once = stripInternalMediaOmissionLines(`${REPORTED_BODY}\n${OMISSION_LINE}`);
    expect(stripInternalMediaOmissionLines(once)).toBe(once);
  });
});

describe('isInternalMediaOmissionLine', () => {
  test('识别内部占位行(允许前后空白与 Windows 换行)', () => {
    expect(isInternalMediaOmissionLine(OMISSION_LINE)).toBe(true);
    expect(isInternalMediaOmissionLine(`  ${OMISSION_LINE}\r`)).toBe(true);
    expect(isInternalMediaOmissionLine('普通正文')).toBe(false);
  });
});