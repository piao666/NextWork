/**
 * 工作目录护栏(2026-11-13 杜英含数据丢失事故的防护,见 memory:
 * installer-update-deletes-nested-user-workdir-1113)。
 *
 * 事故形态:用户把工作目录选在程序安装目录内部(如
 * `D:\软件\NextWork\NextWork\project1`,安装目录为 `D:\软件\NextWork`)。
 * 版本更新时安装器把旧安装目录整树改名成备份再递归删除,嵌套其中的
 * 工作目录连同全部产物一起被卷走,且 Remove-Item -Force 不进回收站。
 *
 * 所有「写工作目录」的主进程入口(agent working_directory / 全局
 * workingDirectory 配置 / 会话 cwd)都必须先过 isInsideInstallDirectory。
 * 渲染侧另有一层交互级拦截(选完目录立即 toast),但以主进程闸门为准。
 */
import path from 'node:path';

import { app } from 'electron';

/** 归一化路径用于大小写/分隔符不敏感比较(Windows 文件系统语义)。 */
const normalizeForCompare = (p: string): string => {
  try {
    return path.resolve(p).toLowerCase();
  } catch {
    return p.toLowerCase();
  }
};

/** 程序安装目录(生产 = 安装目录;dev = electron dist,开发态不会选那里,无害)。 */
export function getInstallDirectory(): string {
  return path.dirname(app.getPath('exe'));
}

/**
 * candidatePath 是否等于安装目录或位于安装目录内部(含多层嵌套,
 * 事故里就是嵌套两层)。安装目录内部的任何路径都不允许作为工作目录。
 */
export function isInsideInstallDirectory(candidatePath: string): boolean {
  const candidate = normalizeForCompare(candidatePath).replace(/[\\/]+$/, '');
  if (!candidate) return false;
  const installDir = normalizeForCompare(getInstallDirectory()).replace(/[\\/]+$/, '');
  if (!installDir) return false;
  return candidate === installDir || candidate.startsWith(installDir + '\\');
}

/** 统一的拒绝文案(渲染侧 toast / IPC error 共用同一口径)。 */
export const WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE =
  '工作目录不能设置在程序安装目录内——版本更新时安装目录会被整体替换,里面的文件会被删除。请选择安装目录以外的位置。';
