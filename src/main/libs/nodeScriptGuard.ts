/**
 * nodeScriptGuard — [2026-11-11 W1-2] 「node 进程没有主脚本」守卫的纯函数判定。
 *
 * 背景（1111 诊断包 2e712cff，2026-11-09 现场）：用户自建 MCP server「委屈」
 * 配置为 `command=node, args=[]`。resolveStdioCommand 忠实透传空 args（win 打包
 * 无系统 node 时换成 Electron runtime + --require hide-init），引擎 spawn 出一个
 * **无主脚本的 node 进程** —— node 在没有脚本参数时把 STDIN 当程序源读取，
 * MCP JSON-RPC 行（`{"method":"initialize",...}`）被当 JS 求值，当场
 * `SyntaxError: Unexpected token ':'`。该 server 从未说过一个字 MCP，但引擎每轮
 * run prep 都为它白等满 30 秒 initialize 超时（当天 2636 次崩溃日志）。
 *
 * 判定方向刻意保守：**认不全的 node 选项不吃值**，最多把选项的值当成脚本 →
 * 判「有脚本」→ 不拦（维持现状，只是继续 30s 超时），绝不把能跑的 server 拦死；
 * 空args/纯选项 args 则必判「无脚本」。误杀为零优先。
 *
 * 独立成文件的原因：resolveStdioCommand / mcpServerManager 两处（历史重复的）
 * 实现、ipcHandlers 的保存期校验三处共用，且要能在 vitest 里直接测（那些模块
 * import electron，测试环境加载不了）。
 */

/** node 家族命令识别：裸命令、.cmd/.exe 变体、绝对路径（按 basename 判）。 */
export function isNodeFamilyCommand(command: string): boolean {
  const normalized = command.trim().toLowerCase();
  if (!normalized) return false;
  const basename = normalized
    .slice(Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/')) + 1);
  return basename === 'node' || basename === 'node.exe' || basename === 'node.cmd';
}

/**
 * node CLI 中会「吃掉」后随一个值参数的常见选项。认不全也安全（见文件头）：
 * 认不全的选项不吃值，最坏把值当脚本 → 判有脚本 → 不拦。
 */
const NODE_OPTIONS_WITH_VALUE = new Set([
  '-r', '--require',
  '--max-old-space-size', '--heap-source-size', '--stack-size',
  '--redirect-warnings', '--openssl-config',
  '--cpu-prof-dir', '--heap-prof-dir', '--trace-event-file-pattern',
  '--title',
  // [2026-11-11 复核补充] node --help/--v8-options 核实的真实取值选项
  // （两 token 形态）；缺了它们会把「--import x.js server.js」的 x.js 当
  // 主脚本——保守方向（放行），但补上判得更准。
  '--import', '--loader', '--env-file', '--conditions', '--input-type',
  '--cpu-prof-name', '--heap-prof-name', '--diagnostic-dir',
  '--snapshot-blob', '--build-snapshot',
]);

/**
 * 自带程序源的选项（-e "code"）：不需要也不该有主脚本，当「有程序」放行。
 * 单 token 形态（--eval=code / --print=code）同样自含——2026-11-11 复核实证
 * `node --eval="console.log(42)"` 正常运行，此前按「无主脚本」误拦，是
 * 「误杀为零」不变量的唯一实测破口。
 */
const NODE_SELF_CONTAINED_OPTIONS = new Set(['-e', '--eval', '-p', '--print']);

function isNodeSelfContainedOption(arg: string): boolean {
  return NODE_SELF_CONTAINED_OPTIONS.has(arg)
    || arg.startsWith('--eval=')
    || arg.startsWith('--print=');
}

/**
 * args 里是否存在 node 的主脚本（第一个非选项 positional）。
 * `--` 之后全部视为 positional（脚本 + 传给脚本的参数）。
 */
export function argsProvideNodeScript(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      return i + 1 < args.length;
    }
    if (!arg.startsWith('-')) {
      return true;
    }
    if (isNodeSelfContainedOption(arg)) {
      return true;
    }
    if (NODE_OPTIONS_WITH_VALUE.has(arg)) {
      i++; // 该选项的值不是脚本，跳过
    }
    // 其余选项（--inspect、--experimental-*、--opt=value 单 token 形态）不吃值
  }
  return false;
}

/**
 * 保存期校验用的组合判定：命令是 node 家族且 args 提供不了主脚本 → 该配置
 * 产出的进程绝不会说 MCP。调用方负责给出用户可读的错误/跳过日志。
 */
export function nodeLaunchMissingScript(command: string, args: readonly string[]): boolean {
  return isNodeFamilyCommand(command) && !argsProvideNodeScript(args);
}
