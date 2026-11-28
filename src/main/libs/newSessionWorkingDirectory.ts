import { AgentId } from '../../shared/agent';

/**
 * 主 agent 新建对话用哪个工作目录（2026-11-28 用户拍板）。
 *
 *   1. 点「新建对话」回到首页时先看一眼：本地的工作目录还在不在。首页显示的就是判定的
 *      结果——在，就显示它；不在，直接显示默认 project 目录。
 *   2. 发送消息那一刻再判一次（以发送时为准）：目标目录还在就用它；已被删除 → 立马用
 *      默认 project 目录（~/NextWork/project），不弹窗、不重建、不再找别的候选。
 *
 * 「目标目录」= 首页传来的目录（手选的，或首页回显的默认值），没传则是上次工作目录
 * （主 agent 最近有动静的对话的 cwd，按 updated_at 取）。
 *
 * ⚠️ 传来的目录一律要判存在性：「手选优先」只在渲染层成立，主进程分不清传来的是手选
 * 还是首页回显的默认值。2026-11-28 实测：删掉 D:\test 后首页仍回显它、原样传下来，旧版对
 * 显式 cwd 直接放行 ⇒ 新对话又落回已删除的 D:\test。
 *
 * 只管「主 agent 新建对话」这一条路。范围外：
 *   - 过往对话（目录没了走 11-19 的恢复弹窗，见 CoworkView 的 verifySessionWorkingDirectory）；
 *   - 数字员工（有自己的预设目录，本函数返回 null，交回调用方原有的解析）。
 *
 * 判定只做 exists + isDirectory，**不 mkdir**：resolveTaskWorkingDirectory 遇到不存在的
 * 目录会递归建出来，放在它之前判才有意义——否则刚被删掉的目录会被原样重建，永远落不到
 * 默认 project 目录。
 */

export interface ResolveNewSessionWorkingDirectoryParams {
  /** 渲染层传来的目录（首页手选的，或首页回显的默认值）。 */
  cwd?: string;
  /** 会话归属的 agent。 */
  agentId?: string | null;
  /** 上次工作目录：主 agent 最近有动静的对话的 cwd；没有历史时为空串。 */
  lastWorkingDirectory: string;
  /** 没有任何历史对话时的起点（cowork_config.workingDirectory）。 */
  fallbackWorkingDirectory: string;
  /** 默认 project 目录（resolveDefaultProjectDirectory，调用方传入，避免这里再写一份路径）。 */
  defaultProjectDirectory: string;
  /** 只读探测：目录是否存在且是文件夹。注入以便测试。 */
  isExistingDirectory: (dir: string) => boolean;
}

export interface ResolveNewSessionWorkingDirectoryResult {
  workingDirectory: string;
  /** 用上了哪个：首页传来的 / 上次工作目录 / 全局起点 / 默认 project 目录。 */
  source: 'explicit' | 'last' | 'fallback' | 'default-project';
  /** 目标目录已不存在：落到了默认 project 目录。 */
  fellBackToDefaultProject: boolean;
}

/**
 * 返回 null = 「这次不归我管」（数字员工），调用方照旧走 resolveAgentDefaultWorkingDirectory。
 */
const resolveNewSessionWorkingDirectory = (
  params: ResolveNewSessionWorkingDirectoryParams,
): ResolveNewSessionWorkingDirectoryResult | null => {
  const { isExistingDirectory, defaultProjectDirectory } = params;
  const isMainAgent = (params.agentId?.trim() || AgentId.Main) === AgentId.Main;
  const explicit = params.cwd?.trim() || '';
  if (!isMainAgent) {
    // 数字员工：显式传了目录就原样用（与改动前一致），否则交回调用方原有的解析。
    if (explicit) {
      return { workingDirectory: explicit, source: 'explicit', fellBackToDefaultProject: false };
    }
    return null;
  }

  // 主 agent：只认一个目标目录——传来了就用传来的，没传用上次工作目录。
  const target = explicit || params.lastWorkingDirectory.trim();
  if (target) {
    if (isExistingDirectory(target)) {
      return { workingDirectory: target, source: explicit ? 'explicit' : 'last', fellBackToDefaultProject: false };
    }
    // 目标目录已被删除/移动：直接落默认 project 目录，不再接着试别的候选。
    return { workingDirectory: defaultProjectDirectory, source: 'default-project', fellBackToDefaultProject: true };
  }

  // 没有任何历史对话、也没传目录：从全局起点出发；它也不在了同样落默认 project 目录。
  const fallback = params.fallbackWorkingDirectory.trim();
  if (fallback && isExistingDirectory(fallback)) {
    return { workingDirectory: fallback, source: 'fallback', fellBackToDefaultProject: false };
  }
  return { workingDirectory: defaultProjectDirectory, source: 'default-project', fellBackToDefaultProject: true };
};

export default resolveNewSessionWorkingDirectory;
