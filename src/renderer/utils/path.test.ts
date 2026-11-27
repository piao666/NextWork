import { describe, expect, test } from 'vitest';

import { isInsideInstallDirectory } from './path';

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
