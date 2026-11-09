import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { setNativeTraceDir } from './layaNativeTrace';
import { appendSkillRoutingTraceLine, getSkillRoutingTraceFile, SkillRoutingTrace } from './skillRoutingTrace';

afterEach(() => {
  setNativeTraceDir(undefined);
});

const traceLine = (overrides: Partial<SkillRoutingTrace> = {}): SkillRoutingTrace => ({
  run_id: 'r1',
  ts: '2026-11-09T10:00:00.000Z',
  whitelist_version: 'active-skill-v2',
  arm: 'active',
  arm_bucket: 77,
  candidates: ['office-docx'],
  laya: { called: true, status: 'valid_skill', selected: 'office-docx', confidence: 0.6, none_probability: 0.1, ms: 340, fallback_reason: null },
  native_stage2: { called: false, reason: null, selected: null, ms: null },
  final_filter: ['office-docx'],
  double_failure: false,
  ...overrides,
});

describe('skillRoutingTrace', () => {
  test('no trace file when trace dir is not configured (no-op, never throws)', () => {
    expect(getSkillRoutingTraceFile()).toBeNull();
    expect(() => appendSkillRoutingTraceLine(traceLine())).not.toThrow();
  });

  test('writes append-only JSONL lines into the native trace dir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skill-routing-trace-'));
    setNativeTraceDir(dir);
    try {
      expect(getSkillRoutingTraceFile()).toBe(join(dir, 'skill-routing-trace.jsonl'));
      appendSkillRoutingTraceLine(traceLine());
      appendSkillRoutingTraceLine(traceLine({ run_id: 'r2', arm: 'native_control', arm_bucket: 3 }));
      const lines = readFileSync(join(dir, 'skill-routing-trace.jsonl'), 'utf8').trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0]).run_id).toBe('r1');
      expect(JSON.parse(lines[1]).arm).toBe('native_control');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a failing write never throws (trace must not affect routing)', () => {
    // 目录被文件占位 → mkdir/append 失败 → 只告警不抛。
    setNativeTraceDir(join(tmpdir(), 'skill-routing-trace-', 'not-a-dir'));
    expect(() => appendSkillRoutingTraceLine(traceLine())).not.toThrow();
  });
});
