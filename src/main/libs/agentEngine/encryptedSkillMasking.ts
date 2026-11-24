/**
 * 11-12 技能静态加密:运行步骤的加密技能 read 结果遮蔽(设计 §13.2)。
 *
 * 引擎把明文整篇供给模型(功能不受影响);应用侧在落库/emit 前把工具结果替换为
 * 占位——渲染层、导出、诊断包(app 消息)自动跟随。判据:read 工具 + 路径后缀命中
 * skills/<加密技能目录名>/SKILL.md(~ 展开 + resolve + 斜杠归一 + 小写;小写比较
 * 同时吸收 skills/SKILLs 两种根拼写)。共享给 openclawRuntimeAdapter(实时+回灌)
 * 与 subagent/historyParser(子代理历史)。
 *
 * 2026-11-16 增补(乱码泄漏):模型被要求"查看 SKILL.md"时会绕开 read 工具用
 * exec/Shell(Get-Content/cat/type)直倒密封文件——密文原文进了工具结果与界面。
 * 两层补口:① exec 族工具的命令文本里出现加密技能 SKILL.md 路径(任意位置,
 * 前后缀随命令形态)同样登记遮蔽;② 内容级兜底——结果文本以 OCENC1 魔数开头
 * (密封文件倾倒的必然形态)即遮蔽,覆盖命令形态千变万化的情况。
 */
import * as os from 'os';
import * as path from 'path';

export const ENCRYPTED_SKILL_RESULT_PLACEHOLDER = '🔒 该技能内容已加密，此处不展示明文';

const isEncryptedSkillReadToolName = (toolName: string): boolean => {
  const normalized = toolName.trim().toLowerCase();
  return normalized === 'read' || normalized === 'readfile';
};

/** 模型可用来倾倒文件的 Shell 族工具(exec 为本应用的实际工具名)。 */
const isEncryptedSkillShellToolName = (toolName: string): boolean => {
  const normalized = toolName.trim().toLowerCase();
  return normalized === 'exec' || normalized === 'bash' || normalized === 'shell'
    || normalized === 'powershell' || normalized === 'terminal';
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

const shellCommandArgument = (args: unknown): string => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  const record = args as Record<string, unknown>;
  for (const key of ['command', 'cmd', 'script', 'code', 'input'] as const) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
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

/** 命令文本任意位置出现加密技能的 SKILL.md 路径(Get-Content ".../SKILL.md" 等)。 */
const isEncryptedSkillPathInCommand = (
  command: string,
  encryptedDirNames: ReadonlySet<string>,
): boolean => {
  if (encryptedDirNames.size === 0 || !command.trim()) return false;
  const normalized = command.replace(/\\/g, '/').toLowerCase();
  for (const dirName of encryptedDirNames) {
    const dir = dirName.trim().replace(/\\/g, '/').toLowerCase();
    if (dir && normalized.includes(`/skills/${dir}/skill.md`)) return true;
  }
  return false;
};

export const isEncryptedSkillRead = (
  toolName: string,
  args: unknown,
  encryptedDirNames: ReadonlySet<string>,
): boolean => {
  if (isEncryptedSkillReadToolName(toolName)) {
    return isEncryptedSkillReadPath(readToolPathArgument(args), encryptedDirNames);
  }
  if (isEncryptedSkillShellToolName(toolName)) {
    return isEncryptedSkillPathInCommand(shellCommandArgument(args), encryptedDirNames);
  }
  return false;
};

/**
 * 内容级兜底:工具结果文本以 OCENC1 魔数开头 = 密封文件被整篇倾倒
 * (Get-Content/type/cat 直出密文的必然形态)。命令形态无法穷举,
 * 靠结果自身形态识别。
 */
export const looksLikeEncryptedSkillSealDump = (text: string): boolean => {
  if (!text) return false;
  return text.trimStart().slice(0, 6) === 'OCENC1';
};
