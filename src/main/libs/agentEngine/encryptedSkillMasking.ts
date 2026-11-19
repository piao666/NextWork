/**
 * 11-12 技能静态加密:运行步骤的加密技能 read 结果遮蔽(设计 §13.2)。
 *
 * 引擎把明文整篇供给模型(功能不受影响);应用侧在落库/emit 前把工具结果替换为
 * 占位——渲染层、导出、诊断包(app 消息)自动跟随。判据:read 工具 + 路径后缀命中
 * skills/<加密技能目录名>/SKILL.md(~ 展开 + resolve + 斜杠归一 + 小写;小写比较
 * 同时吸收 skills/SKILLs 两种根拼写)。共享给 openclawRuntimeAdapter(实时+回灌)
 * 与 subagent/historyParser(子代理历史)。
 */
import * as os from 'os';
import * as path from 'path';

export const ENCRYPTED_SKILL_RESULT_PLACEHOLDER = '🔒 该技能内容已加密，此处不展示明文';

const isEncryptedSkillReadToolName = (toolName: string): boolean => {
  const normalized = toolName.trim().toLowerCase();
  return normalized === 'read' || normalized === 'readfile';
};

export const readToolPathArgument = (args: unknown): string => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  const record = args as Record<string, unknown>;
  for (const key of ['path', 'file_path', 'filePath', 'target_file', 'targetFile'] as const) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

const isEncryptedSkillReadPath = (
  requestedPath: string,
  encryptedDirNames: ReadonlySet<string>,
): boolean => {
  if (encryptedDirNames.size === 0) return false;
  const trimmed = requestedPath.trim();
  if (!trimmed) return false;
  let expanded = trimmed;
  if (expanded.startsWith('~')) {
    expanded = path.join(os.homedir(), expanded.slice(1));
  }
  const resolved = path.resolve(expanded).replace(/\\/g, '/').toLowerCase();
  for (const dirName of encryptedDirNames) {
    const dir = dirName.trim().replace(/\\/g, '/').toLowerCase();
    if (!dir) continue;
    const suffix = `/skills/${dir}/skill.md`;
    // 后缀命中覆盖四族实际形态(~ 压缩 junction / 绝对 / canonical 正斜杠 / 裸相对)。
    if (resolved.endsWith(suffix) || resolved === `skills/${dir}/skill.md`) {
      return true;
    }
  }
  return false;
};

export const isEncryptedSkillRead = (
  toolName: string,
  args: unknown,
  encryptedDirNames: ReadonlySet<string>,
): boolean => {
  if (!isEncryptedSkillReadToolName(toolName)) return false;
  return isEncryptedSkillReadPath(readToolPathArgument(args), encryptedDirNames);
};
