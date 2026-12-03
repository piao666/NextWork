import { describe, expect, test } from 'vitest';

import { isDirectoryMissing, isInsideInstallDirectory } from './path';

const INSTALL_DIR = 'D:\\软件\\NextWork';

describe('isInsideInstallDirectory(渲染侧)', () => {
  test('安装目录本身被拒', () => {
    expect(isInsideInstallDirectory(INSTALL_DIR, INSTALL_DIR)).toBe(true);
  });

  test('嵌套两层被拒(事故形态)', () => {
    expect(isInsideInstallDirectory('D:\\软件\\NextWork\\NextWork\\project1', INSTALL_DIR)).toBe(true);
  });

  test('大小写与斜杠不敏感', () => {
    expect(isInsideInstallDirectory('d:/软件/nextwork/project', INSTALL_DIR)).toBe(true);
    expect(isInsideInstallDirectory('D:\\软件\\NEXTWORK\\', INSTALL_DIR)).toBe(true);
  });

  test('安装目录外部放行', () => {
    expect(isInsideInstallDirectory('D:\\杜\\project', INSTALL_DIR)).toBe(false);
    expect(isInsideInstallDirectory('D:\\软件\\NextWork2\\project', INSTALL_DIR)).toBe(false);
  });

  test('空路径放行(由必填校验兜底)', () => {
    expect(isInsideInstallDirectory('', INSTALL_DIR)).toBe(false);
    expect(isInsideInstallDirectory('   ', INSTALL_DIR)).toBe(false);
  });

  test('安装目录为空时一律放行(取不到目录不阻断选择)', () => {
    expect(isInsideInstallDirectory('D:\\杜\\project', '')).toBe(false);
  });
});

describe('isDirectoryMissing(statFile 返回值 → 目录是否确实没了)', () => {
  test('目录还在', () => {
    expect(isDirectoryMissing({ success: true, isDirectory: true })).toBe(false);
  });

  // 2026-11-28 写错过一次：statFile 对不存在的路径返回的是 success:false + ENOENT,
  // 不是 success:true + isDirectory:false。按后者判死的话已删除目录永远过滤不掉。
  test('目录被删(statFile 的真实返回: success=false + ENOENT) → 判死', () => {
    expect(isDirectoryMissing({ success: false, error: "ENOENT: no such file or directory, stat 'D:\\test'" })).toBe(true);
  });

  test('路径被换成同名文件 → 判死', () => {
    expect(isDirectoryMissing({ success: true, isDirectory: false })).toBe(true);
  });

  test('上级不是目录(ENOTDIR) → 判死', () => {
    expect(isDirectoryMissing({ success: false, error: 'ENOTDIR: not a directory' })).toBe(true);
  });

  test('权限/盘符等其它失败 → 按还在,不因探测抖动丢目录', () => {
    expect(isDirectoryMissing({ success: false, error: 'EPERM: operation not permitted' })).toBe(false);
    expect(isDirectoryMissing({ success: false, error: 'Failed to stat file' })).toBe(false);
  });

  test('没返回(undefined/null) → 按还在', () => {
    expect(isDirectoryMissing(undefined)).toBe(false);
    expect(isDirectoryMissing(null)).toBe(false);
  });
});
