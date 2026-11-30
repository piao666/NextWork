import { describe, expect, test } from 'vitest';

import { isGeometryRedrawWorse, readShowWidgetBrief } from './openclawRuntimeAdapter';

describe('isGeometryRedrawWorse（2026-11-26 会话 5c1b705d）', () => {
  test('severe 变少但流程语义问题变多：算更差（退回旧版）', () => {
    // 现场：登录图 severe 2→1，但重画版丢了两个节点、分支连错（流程语义 1→4）。
    expect(isGeometryRedrawWorse({ severe: 2, flow: 1 }, { severe: 1 + 4, flow: 4 })).toBe(true);
    expect(isGeometryRedrawWorse({ severe: 5, flow: 2 }, { severe: 4, flow: 3 })).toBe(true);
  });

  test('流程语义问题变少：哪怕 severe 变多也算变好（连对了比少几处压线重要）', () => {
    expect(isGeometryRedrawWorse({ severe: 3, flow: 2 }, { severe: 5, flow: 0 })).toBe(false);
  });

  test('流程语义问题一样多：按 severe 总数比（与原判据一致）', () => {
    expect(isGeometryRedrawWorse({ severe: 1, flow: 0 }, { severe: 2, flow: 0 })).toBe(true);
    expect(isGeometryRedrawWorse({ severe: 2, flow: 0 }, { severe: 2, flow: 0 })).toBe(false);
    // 老基线没有 flow：按 0 算。
    expect(isGeometryRedrawWorse({ severe: 1 }, { severe: 2 })).toBe(true);
    expect(isGeometryRedrawWorse({ severe: 3 }, { severe: 2 })).toBe(false);
  });
});

describe('readShowWidgetBrief', () => {
  test('取 show_widget 参数里的 widget_code；拿不到返回 null', () => {
    expect(readShowWidgetBrief({ title: '登录', widget_code: '图型：流程图' })).toBe('图型：流程图');
    expect(readShowWidgetBrief({ title: '登录' })).toBeNull();
    expect(readShowWidgetBrief(undefined)).toBeNull();
    expect(readShowWidgetBrief('widget_code')).toBeNull();
  });
});
