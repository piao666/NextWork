import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  buildWidgetGuidelines,
  CORE_GUIDELINE_MODULE,
  GUIDELINE_MODULES,
  readGuidelineModule,
} from './widgetGuidelines';

const tempDirs: string[] = [];

const makeDir = (files: Record<string, string>): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-guidelines-'));
  tempDirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), body, 'utf8');
  }
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('buildWidgetGuidelines', () => {
  test('_core 必带，模块按固定顺序拼接', () => {
    const dir = makeDir({
      '_core.md': 'CORE',
      'art.md': 'ART',
      'diagram.md': 'DIAGRAM',
      'mockup.md': 'MOCKUP',
    });
    const result = buildWidgetGuidelines({ dir, module: 'diagram' });
    expect(result.text).toBe('CORE\n\n---\n\nDIAGRAM');
    expect(result.modules).toEqual(['_core', 'diagram']);
    expect(result.missing).toEqual([]);
  });

  test('没有模块时只返回 _core', () => {
    const dir = makeDir({ '_core.md': 'CORE', 'chart.md': 'CHART' });
    const result = buildWidgetGuidelines({ dir, module: null });
    expect(result.text).toBe('CORE');
    expect(result.modules).toEqual([CORE_GUIDELINE_MODULE]);
  });

  test('模块文件缺失时记进 missing，不影响 _core', () => {
    const dir = makeDir({ '_core.md': 'CORE' });
    const result = buildWidgetGuidelines({ dir, module: 'mockup' });
    expect(result.text).toBe('CORE');
    expect(result.missing).toEqual(['mockup']);
  });

  test('_core 缺失直接抛错（打包漏资源不能静默降级）', () => {
    const dir = makeDir({ 'chart.md': 'CHART' });
    expect(() => buildWidgetGuidelines({ dir, module: 'chart' })).toThrow(/not found/);
  });

  test('超过软上限时追加提示而不截断', () => {
    const dir = makeDir({ '_core.md': 'C'.repeat(120), 'chart.md': 'X'.repeat(120) });
    const result = buildWidgetGuidelines({ dir, module: 'chart', softLimitChars: 50 });
    expect(result.text).not.toBe('C'.repeat(120));
    expect(result.text).toContain('超过建议上限');
    // 正文没有被截断。
    expect(result.text).toContain('X'.repeat(120));
  });

  test('缓存命中后不再重复读盘', () => {
    const dir = makeDir({ '_core.md': 'CORE', 'chart.md': 'CHART' });
    const cache = new Map<string, string | null>();
    buildWidgetGuidelines({ dir, module: 'chart', cache });
    expect(cache.has('_core')).toBe(true);
    expect(cache.has('chart')).toBe(true);
    // 文件删掉后仍能命中缓存。
    fs.rmSync(path.join(dir, 'chart.md'));
    expect(buildWidgetGuidelines({ dir, module: 'chart', cache }).text).toContain('CHART');
  });

  test('空文件当作缺失', () => {
    const dir = makeDir({ '_core.md': 'CORE', 'art.md': '   \n  ' });
    expect(readGuidelineModule(dir, 'art')).toBeNull();
    expect(buildWidgetGuidelines({ dir, module: 'art' }).missing).toEqual(['art']);
  });

  test('模块清单与出图模块枚举一致', () => {
    expect([...GUIDELINE_MODULES]).toEqual(['diagram', 'chart', 'mockup', 'interactive', 'art']);
  });
});

describe('resources/widget-guidelines 实际资源', () => {
  const realDir = path.resolve(__dirname, '../../../../resources/widget-guidelines');

  test('五个模块与 _core 都在，且每个模块都能装上', () => {
    for (const module of GUIDELINE_MODULES) {
      const result = buildWidgetGuidelines({ dir: realDir, module });
      expect(result.missing).toEqual([]);
      expect(result.text.length).toBeGreaterThan(200);
      expect(result.modules).toEqual([CORE_GUIDELINE_MODULE, module]);
    }
  });

  test('_core 声明了 --viz-* 契约与 8 个色系', () => {
    const core = readGuidelineModule(realDir, CORE_GUIDELINE_MODULE) ?? '';
    expect(core).toContain('--viz-bg-primary');
    expect(core).toContain('--viz-text-primary');
    for (const hue of ['neutral', 'blue', 'teal', 'green', 'amber', 'coral', 'red', 'purple']) {
      expect(core).toContain(hue);
    }
    // 硬约束不能丢。
    expect(core).toContain('viewBox');
    expect(core).toContain('680');
    expect(core).toContain('禁止');
  });

  test('每个模块都遵守 _core 的硬约束：不写死色值、不用渐变', () => {
    for (const module of GUIDELINE_MODULES) {
      const body = readGuidelineModule(realDir, module) ?? '';
      // 允许出现 hex 仅限 _core 的参考表；模块正文不应写死大段色值。
      const hardcoded = body.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
      expect(hardcoded.length).toBeLessThanOrEqual(2);
      // art 是唯一允许一个 linearGradient 的模块（表达连续物理属性），且必须写明「最多一个」。
      if (module === 'art') {
        expect(body).toContain('最多一个');
      } else {
        expect(body).not.toContain('<linearGradient');
      }
    }
  });

  test('HTML 模块把沙箱限制写清楚（令牌白名单 + 禁止外部资源）', () => {
    const mockup = readGuidelineModule(realDir, 'mockup') ?? '';
    expect(mockup).toContain('sandbox');
    expect(mockup).toContain('allow-same-origin');
    expect(mockup).toContain('禁止请求外部资源');
    const interactive = readGuidelineModule(realDir, 'interactive') ?? '';
    expect(interactive).toContain('allow-scripts');
    expect(interactive).toContain('sr-only');
  });

  test('diagram 模块规定所有精确“否”标签与对应出边统一使用异常样式', () => {
    const diagram = readGuidelineModule(realDir, 'diagram') ?? '';
    expect(diagram).toContain('所有精确标签「否」都视为异常分支，无例外');
    expect(diagram).toContain('两者都用 `var(--viz-danger)`');
    expect(diagram).toContain('该出边必须加 `stroke-dasharray: 4 3`');
    expect(diagram).toContain('正常「是」分支保持 `var(--viz-blue-500)` 蓝色实线');
  });

  test('diagram 模块把状态、动作和独立转移分开，并允许可重新打开的关闭状态有出边', () => {
    const diagram = readGuidelineModule(realDir, 'diagram') ?? '';
    expect(diagram).toContain('状态只能放在节点框内，动作只能写在转移线上');
    expect(diagram).toContain('`来源 --动作--> 目标`');
    expect(diagram).toContain('禁止不同转移共用线段、回退总线或中途汇线');
    expect(diagram).toContain('「已关闭」若存在「重新打开」出边，就不是终态');
  });

  test('chart 模块要求查色卡表，且禁止外部图表库', () => {
    const chart = readGuidelineModule(realDir, 'chart') ?? '';
    expect(chart).toContain('Chart.js');
    expect(chart).toContain('不要引入');
    expect(chart).toContain('--viz-blue-500');
    expect(chart).toContain('其余用 `--viz-blue-300`');
    expect(chart).toContain('颜色深度不能超过最大值柱');
    expect(chart).toContain('data-chart');
  });
  test('甘特图规范随 diagram 装载，且覆盖通用节点的间距和单强调规则', () => {
    const result = buildWidgetGuidelines({ dir: realDir, module: 'diagram' });
    expect(result.text).toContain('7.1 甘特图 / 横向排期表');
    expect(result.text).toContain('行高 44–52、条高 28–32');
    expect(result.text).toContain('每条任务条必须有可见文字');
    expect(result.text).toContain('不得为了塞字加宽任务条');
    expect(result.text).toContain('甘特图例外：说明书明确列出的关键卡点全部保留');
    expect(result.text).toContain('不得为了填满图面延长工期');
  });

});
