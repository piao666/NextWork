/**
 * 要求台账守卫反例测试（P2.0b 三类反例：并发 / 伪造 / 缺失身份）。
 * 守卫核心为纯函数（openclaw-extensions/nextwork-requirements-guard/guard-core.ts）。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  appendAudit,
  commandOf,
  decideGuard,
  OFFICE_SOURCE_PARSE_RE,
  taskExistsIn,
} from '../openclaw-extensions/nextwork-requirements-guard/guard-core';

const tempDirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const reqEvent = (args: Record<string, unknown> = {}) => ({
  toolName: 'requirements_start_task',
  params: { arguments: args },
});

describe('missing identity (fail-closed)', () => {
  test('no sessionKey blocks requirements tools', () => {
    const d = decideGuard(reqEvent({ cwd: '/w' }), { workspaceDir: '/w' });
    expect(d.action).toBe('block');
    expect(d.blockReason).toMatch(/missing sessionKey/);
  });
  test('no workspaceDir blocks requirements tools', () => {
    const d = decideGuard(reqEvent(), { sessionKey: 'agent:main:s1' });
    expect(d.action).toBe('block');
  });
});

describe('forged identity', () => {
  const ctx = { sessionKey: 'agent:main:s1', workspaceDir: '/w1' };
  test('model-supplied mismatching sessionKey is blocked', () => {
    const d = decideGuard(reqEvent({ sessionKey: 'agent:main:s2', cwd: '/w1' }), ctx);
    expect(d.action).toBe('block');
    expect(d.blockReason).toMatch(/sessionKey/);
  });
  test('model-supplied mismatching cwd is blocked', () => {
    const d = decideGuard(reqEvent({ cwd: '/w2' }), ctx);
    expect(d.action).toBe('block');
    expect(d.blockReason).toMatch(/working directory/);
  });
});

describe('trusted injection and concurrent sessions', () => {
  test('absent identity is injected from trusted ctx', () => {
    const d = decideGuard(reqEvent({ sources: [] }), { sessionKey: 'agent:main:s1', workspaceDir: '/w1' });
    expect(d.action).toBe('mutate');
    expect(d.params?.arguments).toMatchObject({ sessionKey: 'agent:main:s1', cwd: '/w1', sources: [] });
  });
  test('concurrent sessions inject their own identity; cross-pair is blocked', () => {
    const ctxA = { sessionKey: 'agent:main:sA', workspaceDir: '/a' };
    const ctxB = { sessionKey: 'agent:main:sB', workspaceDir: '/b' };
    const a = decideGuard(reqEvent(), ctxA);
    const b = decideGuard(reqEvent(), ctxB);
    expect(a.params?.arguments).toMatchObject({ sessionKey: 'agent:main:sA', cwd: '/a' });
    expect(b.params?.arguments).toMatchObject({ sessionKey: 'agent:main:sB', cwd: '/b' });
    // 并发下拿 A 的身份声明 B 的 cwd → 伪造拦截
    const cross = decideGuard(reqEvent({ cwd: '/b' }), ctxA);
    expect(cross.action).toBe('block');
  });
  test('matching claimed identity passes through as mutate', () => {
    const d = decideGuard(reqEvent({ sessionKey: 'agent:main:s1', cwd: '/w1' }), { sessionKey: 'agent:main:s1', workspaceDir: '/w1' });
    expect(d.action).toBe('mutate');
  });
});

describe('exec office-source parsing: monitor-only audit', () => {
  test('parsing command is audited with task existence, not blocked', () => {
    const cwd = tmp();
    const d = decideGuard(
      { toolName: 'exec', params: { command: `python3 -c "import zipfile; zipfile.ZipFile('${cwd}/x.docx')"` } },
      { sessionKey: 'agent:main:s1', workspaceDir: cwd },
    );
    expect(d.action).toBe('allow');
    expect(d.audit?.kind).toBe('exec-office-parse');
    expect(d.audit?.taskExists).toBe(false);
  });
  test('task existence flips audit flag', () => {
    const cwd = tmp();
    fs.mkdirSync(path.join(cwd, '.office-requirements', 'req-00000001'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.office-requirements', 'req-00000001', 'current.json'), '{"storageVersion":1}');
    expect(taskExistsIn(cwd)).toBe(true);
    const d = decideGuard(
      { toolName: 'exec', params: { command: 'node -e "require(\'jszip\').loadAsync(fs.readFileSync(\'a.pdf\'))"' } },
      { sessionKey: 's', workspaceDir: cwd },
    );
    expect(d.audit?.taskExists).toBe(true);
  });
  test('non-office exec is not audited', () => {
    const d = decideGuard({ toolName: 'exec', params: { command: 'ls -la' } }, { sessionKey: 's', workspaceDir: '/w' });
    expect(d.action).toBe('allow');
    expect(d.audit).toBeUndefined();
  });
  test('heuristic matches common parsers', () => {
    expect(OFFICE_SOURCE_PARSE_RE.test('python3 -c "import pymupdf; d=pymupdf.open(\'a.pdf\')"')).toBe(true);
    expect(OFFICE_SOURCE_PARSE_RE.test('python3 -c "import pdfplumber" # read b.pdf')).toBe(true);
    expect(OFFICE_SOURCE_PARSE_RE.test('node convert.mjs out.docx')).toBe(false);
  });
});

describe('audit persistence', () => {
  test('appendAudit writes jsonl under task workspace root', () => {
    const cwd = tmp();
    appendAudit(cwd, { at: 1, kind: 'requirements', toolName: 'requirements_start_task', sessionKey: 's', cwd, decision: 'mutate' });
    const file = path.join(cwd, '.office-requirements', 'guard-audit.jsonl');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).kind).toBe('requirements');
  });
  test('commandOf tolerates missing params', () => {
    expect(commandOf(undefined)).toBe('');
    expect(commandOf({ command: 'x' })).toBe('x');
    expect(commandOf({ cmd: 'y' })).toBe('y');
  });
});