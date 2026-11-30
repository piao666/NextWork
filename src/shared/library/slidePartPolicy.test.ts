import { describe, expect, test } from 'vitest';
import { isPptxSlidePartBasename, isPptxSlidePartPath } from './slidePartPolicy';

describe('isPptxSlidePartPath', () => {
  // 2026-11-26 诊断包 5b27e039 的 9 个真实文件名（模型自拟「数字+后缀」）。
  test('matches model-chosen slideN-<slug> names from the 5b27e039 session', () => {
    const dir = '/Users/denglingfeng/NextWork/project/ai-intro-ppt/slides/';
    for (const name of [
      'slide1-cover.html',
      'slide2-what-is-ai.html',
      'slide3-history.html',
      'slide4-apps.html',
      'slide5-ml-principle.html',
      'slide6-llm.html',
      'slide7-can-do.html',
      'slide8-cannot-do.html',
      'slide9-start.html',
    ]) {
      expect(isPptxSlidePartPath(`${dir}${name}`), name).toBe(true);
    }
  });

  test('matches plain slideN.html and other separators, any depth and case', () => {
    expect(isPptxSlidePartPath('/cwd/slide1.html')).toBe(true);
    expect(isPptxSlidePartPath('slide12.HTML')).toBe(true);
    expect(isPptxSlidePartPath('D:\\ws\\deck\\slides\\slide7_can_do.html')).toBe(true);
    expect(isPptxSlidePartPath('D:\\ws\\deck\\slides\\slide8.cannot.do.html')).toBe(true);
    expect(isPptxSlidePartPath('/cwd/deck/slides/slide2 what is ai.html')).toBe(true);
    expect(isPptxSlidePartBasename('Slide-3 tmp.html')).toBe(false);
  });

  test('keeps real deliverables that merely start with slide', () => {
    expect(isPptxSlidePartPath('/cwd/output/slide-deck.html')).toBe(false);
    expect(isPptxSlidePartPath('/cwd/output/slides-overview.html')).toBe(false);
    expect(isPptxSlidePartPath('/cwd/output/slide.html')).toBe(false);
    expect(isPptxSlidePartPath('/cwd/output/slides/cover.html')).toBe(false);
    expect(isPptxSlidePartPath('/cwd/output/slide1-cover.htm')).toBe(false);
    expect(isPptxSlidePartPath('/cwd/output/report.html')).toBe(false);
  });
});
