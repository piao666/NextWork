import { describe, expect, test, vi } from 'vitest';

const exePath = vi.hoisted(() => ({
  // 事故里的真实形态:安装目录 D:\软件\NextWork,用户工作目录嵌套两层
  // D:\软件\NextWork\NextWork\project1。
  exe: 'D:\\软件\\NextWork\\NextWork.exe',
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => exePath.exe),
  },
}));

import {
  getInstallDirectory,
  isInsideInstallDirectory,
  WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE,
} from './workingDirectoryGuard.js';

describe('isInsideInstallDirectory', () => {
  test('安装目录本身被拒', () => {
    expect(isInsideInstallDirectory('D:\\软件\\NextWork')).toBe(true);
  });

  test('安装目录内的任意嵌套深度被拒(事故形态:嵌套两层)', () => {
    expect(isInsideInstallDirectory('D:\\软件\\NextWork\\NextWork\\project1')).toBe(true);
    expect(isInsideInstallDirectory('D:\\软件\\NextWork\\project')).toBe(true);
  });

  test('大小写与分隔符不敏感', () => {
    expect(isInsideInstallDirectory('d:/软件/nextwork/nextwork/project1')).toBe(true);
    expect(isInsideInstallDirectory('D:\\软件\\NEXTWORK\\')).toBe(true);
  });

  test('尾部反斜杠的安装目录本身被拒', () => {
    expect(isInsideInstallDirectory('D:\\软件\\NextWork\\')).toBe(true);
  });

  test('安装目录外部放行', () => {
    expect(isInsideInstallDirectory('D:\\软件\\NextWork-other\\project')).toBe(false);
    expect(isInsideInstallDirectory('D:\\杜\\project')).toBe(false);
    expect(isInsideInstallDirectory('C:\\Users\\杜\\NextWork\\project')).toBe(false);
  });

  test('前缀相同但非同一目录的相邻目录放行', () => {
    // D:\软件\NextWork2 与 D:\软件\NextWork 是不同目录,不许误杀。
    expect(isInsideInstallDirectory('D:\\软件\\NextWork2\\project')).toBe(false);
  });

  test('空路径放行(由必填校验兜底,不在此重复拦)', () => {
    expect(isInsideInstallDirectory('')).toBe(false);
  });

  test('getInstallDirectory 返回 exe 所在目录', () => {
    expect(getInstallDirectory()).toBe('D:\\软件\\NextWork');
  });

  test('拒绝文案非空(渲染侧 toast 与 IPC error 共用)', () => {
    expect(WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE.length).toBeGreaterThan(0);
  });
});
