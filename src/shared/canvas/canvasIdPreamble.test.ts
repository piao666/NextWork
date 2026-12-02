import { describe, expect, test } from 'vitest';

import { CANVAS_ID_PREAMBLE_MAX_CHARS, stripLeakedCanvasIdPreamble } from './canvasIdPreamble';

/** 诊断包 9f8daaf4 最终正文开头原文（kimi-k3.1-pro 几何重驱轮）。 */
const REPORTED_PREAMBLE = [
  '新 view.id：',
  '- 图1: cv_d926dbc3a1aa42bfb4a6aed835156d29，高度 420',
  '- 图2: cv_24b94e34fffd413794c23d952bb33ea4，高度 520',
  '- 图3: 复用 cv_010f1a7587714cfcb928b2de1d6b5768，高度 340',
  '',
  '正文按上一轮结构输出，只换 embed ref，其余一致，不汇报修正过程。',
].join('\n');

const BODY = [
  '## 一、先分形态，再谈参数',
  '',
  '耳机选购的第一个岔路口是**佩戴形态**。',
  '',
  '[embed ref="cv_d926dbc3a1aa42bfb4a6aed835156d29" title="三类耳机的筛选维度" height="420" /]',
  '',
  '三条主线的取舍逻辑：',
].join('\n');

describe('stripLeakedCanvasIdPreamble', () => {
  test('剥掉现场正文开头的 view.id 备忘，从第一个标题开始', () => {
    expect(stripLeakedCanvasIdPreamble(`${REPORTED_PREAMBLE}\n${BODY}`)).toBe(BODY);
  });

  test('备忘后紧跟 embed 标记（没有标题）时从 embed 开始', () => {
    const body = '[embed ref="cv_d926dbc3a1aa42bfb4a6aed835156d29" title="图" height="420" /]\n\n讲解';
    expect(stripLeakedCanvasIdPreamble(`图1: cv_d926dbc3a1aa42bfb4a6aed835156d29\n\n${body}`)).toBe(body);
  });

  test('前言里没有裸 id 的正常引子原样保留', () => {
    const text = `先给结论：TWS 最值得买。\n\n${BODY}`;
    expect(stripLeakedCanvasIdPreamble(text)).toBe(text);
  });

  test('id 只在 embed 标记里出现时不动', () => {
    expect(stripLeakedCanvasIdPreamble(BODY)).toBe(BODY);
  });

  test('没有锚点（整条回复在讲 id）不动', () => {
    const text = 'cv_d926dbc3a1aa42bfb4a6aed835156d29 是卡片的文档 id，由工具生成。';
    expect(stripLeakedCanvasIdPreamble(text)).toBe(text);
  });

  test('行内代码里的 id 是讲解，不剥', () => {
    const text = `\`cv_d926dbc3a1aa42bfb4a6aed835156d29\` 是这张图的 id。\n\n${BODY}`;
    expect(stripLeakedCanvasIdPreamble(text)).toBe(text);
  });

  test('前言里有代码围栏不动', () => {
    const text = `\`\`\`\nref=cv_d926dbc3a1aa42bfb4a6aed835156d29\n\`\`\`\n\n${BODY}`;
    expect(stripLeakedCanvasIdPreamble(text)).toBe(text);
  });

  test('前言过长不动（大概率含正文）', () => {
    const long = `${'正文'.repeat(CANVAS_ID_PREAMBLE_MAX_CHARS)} cv_d926dbc3a1aa42bfb4a6aed835156d29\n\n`;
    expect(stripLeakedCanvasIdPreamble(`${long}${BODY}`)).toBe(`${long}${BODY}`);
  });

  test('幂等', () => {
    const once = stripLeakedCanvasIdPreamble(`${REPORTED_PREAMBLE}\n${BODY}`);
    expect(stripLeakedCanvasIdPreamble(once)).toBe(once);
  });
});
