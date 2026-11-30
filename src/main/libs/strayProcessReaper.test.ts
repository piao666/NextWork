import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  reapStrayInstallDirectoryProcesses,
  referencesInstallDirectory,
  snapshotAllProcesses,
} from './strayProcessReaper';

vi.mock('./openclawGatewayProcess', () => ({
  killProcessTree: vi.fn(() => 1),
}));

import { killProcessTree } from './openclawGatewayProcess';

const mockedKill = vi.mocked(killProcessTree);

describe('strayProcessReaper', () => {
  beforeEach(() => {
    mockedKill.mockClear();
  });

  test('referencesInstallDirectory matches tree members case/slash-insensitively', () => {
    const installDir = 'D:\\Program\\NextWork';
    expect(referencesInstallDirectory('D:\\Program\\NextWork', installDir)).toBe(true);
    expect(referencesInstallDirectory('D:\\Program\\NextWork\\NextWork.exe', installDir)).toBe(true);
    // 大小写漂移(2026-11-10 字段教训:Nextwork vs NextWork)。
    expect(referencesInstallDirectory('D:\\program\\nextwork\\resources\\mingit\\bin\\bash.exe', installDir)).toBe(true);
    // 正斜杠写法。
    expect(referencesInstallDirectory('D:/Program/NextWork/gateway.cjs', installDir)).toBe(true);
    // 同前缀不同目录不得误命中。
    expect(referencesInstallDirectory('D:\\Program\\NextWorkTest\\NextWork.exe', installDir)).toBe(false);
    expect(referencesInstallDirectory('D:\\Program\\NextWork-backup\\x.exe', installDir)).toBe(false);
    expect(referencesInstallDirectory(null, installDir)).toBe(false);
    expect(referencesInstallDirectory('', installDir)).toBe(false);
    // 尾反斜杠的安装目录参数本身。
    expect(referencesInstallDirectory('D:\\Program\\NextWork\\', installDir)).toBe(true);
  });

  test('reapStrayInstallDirectoryProcesses kills only in-tree exe processes, skips self and outsiders', () => {
    const snapshot = [
      // 引擎遗留:mingit bash,exe 在树内 → 收割。
      { pid: 1001, executablePath: 'D:\\Program\\NextWork\\resources\\mingit\\bin\\bash.exe', commandLine: 'bash.exe --login -i' },
      // 引擎遗留:node 跑安装树内 runtime 脚本 → 收割。
      { pid: 1002, executablePath: 'D:\\Program\\NextWork\\resources\\node.exe', commandLine: 'node.exe gateway.cjs' },
      // 自己(exe 恰在树内) → 绝不杀。
      { pid: process.pid, executablePath: 'D:\\Program\\NextWork\\NextWork.exe', commandLine: null },
      // 用户程序:命令行引用安装目录但 exe 在树外 → 不杀(资源管理器/编辑器误杀防线)。
      { pid: 2001, executablePath: 'C:\\Windows\\explorer.exe', commandLine: 'explorer.exe D:\\Program\\NextWork\\NextWork\\project1' },
      // 系统进程,exe 在 System32 → 不杀。
      { pid: 3001, executablePath: 'C:\\Windows\\System32\\tar.exe', commandLine: 'tar.exe -xf x.tar' },
      // 路径读不到(权限/已退出) → 不杀,null 视为未知而非命中。
      { pid: 4001, executablePath: null, commandLine: null },
    ];

    const result = reapStrayInstallDirectoryProcesses(
      'D:\\Program\\NextWork',
      'win32',
      snapshot,
    );

    expect(result.scanned).toBe(6);
    expect(result.reaped.map(r => r.pid)).toEqual([1001, 1002]);
    expect(mockedKill).toHaveBeenCalledTimes(2);
    expect(mockedKill).toHaveBeenNthCalledWith(1, 1001, 'SIGKILL');
    expect(mockedKill).toHaveBeenNthCalledWith(2, 1002, 'SIGKILL');
  });

  test('reapStrayInstallDirectoryProcesses reaps nothing outside win32', () => {
    const result = reapStrayInstallDirectoryProcesses('D:\\Program\\NextWork', 'linux' as NodeJS.Platform);
    expect(result.scanned).toBe(0);
    expect(result.reaped).toEqual([]);
    expect(mockedKill).not.toHaveBeenCalled();
  });

  test('snapshotAllProcesses returns empty on non-win32 platforms', () => {
    expect(snapshotAllProcesses('linux' as NodeJS.Platform)).toEqual([]);
    expect(snapshotAllProcesses('darwin' as NodeJS.Platform)).toEqual([]);
  });
});
