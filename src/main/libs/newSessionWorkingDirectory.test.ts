import { describe, expect, test, vi } from 'vitest';

import resolveNewSessionWorkingDirectory from './newSessionWorkingDirectory';

const LAST = 'D:\\test';
const FALLBACK = 'C:\\Users\\u\\NextWork\\project';
const PROJECT = 'C:\\Users\\u\\NextWork\\project';

const makeParams = (
  overrides: Partial<Parameters<typeof resolveNewSessionWorkingDirectory>[0]> = {},
) => {
  const existing = new Set<string>([LAST, FALLBACK, PROJECT]);
  return {
    lastWorkingDirectory: LAST,
    fallbackWorkingDirectory: FALLBACK,
    defaultProjectDirectory: PROJECT,
    isExistingDirectory: (dir: string) => existing.has(dir),
    ...overrides,
  };
};

describe('resolveNewSessionWorkingDirectory', () => {
  test('主 agent：上次工作目录还在 → 用它', () => {
    expect(resolveNewSessionWorkingDirectory(makeParams({ agentId: 'main' }))).toEqual({
      workingDirectory: LAST,
      source: 'last',
      fellBackToDefaultProject: false,
    });
  });

  test('主 agent：上次工作目录被删 → 直接落默认 project 目录，不回落到全局起点', () => {
    const result = resolveNewSessionWorkingDirectory(makeParams({
      agentId: 'main',
      lastWorkingDirectory: 'D:\\已删除',
      isExistingDirectory: (dir) => dir !== 'D:\\已删除',
    }));
    expect(result).toEqual({
      workingDirectory: PROJECT,
      source: 'default-project',
      fellBackToDefaultProject: true,
    });
  });

  test('主 agent：路径还在但不是文件夹（被换成同名文件）→ 同样落默认 project', () => {
    const result = resolveNewSessionWorkingDirectory(makeParams({
      agentId: 'main',
      isExistingDirectory: () => false,
    }));
    expect(result?.workingDirectory).toBe(PROJECT);
    expect(result?.fellBackToDefaultProject).toBe(true);
  });

  test('主 agent：没有任何历史对话 → 从全局起点出发', () => {
    expect(resolveNewSessionWorkingDirectory(makeParams({ agentId: 'main', lastWorkingDirectory: '' }))).toEqual({
      workingDirectory: FALLBACK,
      source: 'fallback',
      fellBackToDefaultProject: false,
    });
  });

  test('主 agent：没有历史、全局起点也没了 → 默认 project', () => {
    const result = resolveNewSessionWorkingDirectory(makeParams({
      agentId: 'main',
      lastWorkingDirectory: '',
      fallbackWorkingDirectory: 'E:\\没了',
      isExistingDirectory: () => false,
    }));
    expect(result).toEqual({
      workingDirectory: PROJECT,
      source: 'default-project',
      fellBackToDefaultProject: true,
    });
  });

  test('agentId 缺省按主 agent 处理', () => {
    expect(resolveNewSessionWorkingDirectory(makeParams({ agentId: undefined }))?.workingDirectory).toBe(LAST);
    expect(resolveNewSessionWorkingDirectory(makeParams({ agentId: '  ' }))?.workingDirectory).toBe(LAST);
  });

  test('首页传来的目录还在 → 用它（手选或首页回显的默认值都一样）', () => {
    const picked = 'E:\\手选';
    expect(resolveNewSessionWorkingDirectory(makeParams({
      agentId: 'main',
      cwd: `  ${picked}  `,
      isExistingDirectory: (dir) => dir === picked,
    }))).toEqual({
      workingDirectory: picked,
      source: 'explicit',
      fellBackToDefaultProject: false,
    });
  });

  test('2026-11-28 现场：删掉 D:\\test 后首页仍传来它 → 发送那一刻立马落默认 project', () => {
    // 主进程分不清传来的是手选还是首页回显的旧值，所以传来的目录也必须判存在性。
    const result = resolveNewSessionWorkingDirectory(makeParams({
      agentId: 'main',
      cwd: LAST,
      isExistingDirectory: (dir) => dir !== LAST,
    }));
    expect(result).toEqual({
      workingDirectory: PROJECT,
      source: 'default-project',
      fellBackToDefaultProject: true,
    });
  });

  test('传来的目录被删时，不偷偷改用别的还在的目录（上次工作目录/全局起点）', () => {
    const probe = vi.fn((dir: string) => dir !== 'D:\\被删的手选');
    const result = resolveNewSessionWorkingDirectory(makeParams({
      agentId: 'main',
      cwd: 'D:\\被删的手选',
      isExistingDirectory: probe,
    }));
    expect(result?.workingDirectory).toBe(PROJECT);
    // 只探测了目标目录本身，没有接着试候选。
    expect(probe).toHaveBeenCalledTimes(1);
  });

  test('数字员工不归本判定管：返回 null 交回原解析，目录在不在都不插手', () => {
    const probe = vi.fn(() => true);
    expect(resolveNewSessionWorkingDirectory(makeParams({ agentId: 'writer', isExistingDirectory: probe }))).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  test('数字员工显式传了目录：原样返回（与旧行为一致）', () => {
    expect(resolveNewSessionWorkingDirectory(makeParams({ agentId: 'writer', cwd: 'D:\\x' }))).toEqual({
      workingDirectory: 'D:\\x',
      source: 'explicit',
      fellBackToDefaultProject: false,
    });
  });
});
