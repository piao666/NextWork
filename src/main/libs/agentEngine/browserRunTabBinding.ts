/**
 * Per-run browser tab binding（P3 并发隔离修复）.
 *
 * 背景：OpenClaw 的 managed browser 只有一个 Chrome profile，工具动作不带
 * `targetId` 时由 runtime 的 `ensureTabAvailable` 取 **profile 级全局**
 * `runtime.lastTargetId` 作为默认目标（`server-context-*.js`）。多会话并发时
 * 谁最后动过页面，后续请求就落到谁的 tab 上——P3 实测 B01 读到了 B03 打开的
 * 本地表单页。
 *
 * runtime 本身支持「按轮把工具钉在某个 tab 上」：`chat.send` 入参的
 * `toolBindings.browser` 会经 `parseBrowserTabToolBinding` 解析，
 * 再由 `applyBrowserTabToolBinding` 强行覆盖模型给的 targetId。缺的只是客户端
 * 从不传它（本仓库此前 `toolBindings` 出现 0 次）。
 *
 * 本模块只负责三件纯逻辑：是否启用、绑定对象怎么拼、从 `/tabs/open` 的返回里
 * 取 targetId；真正的 RPC 调用留在 adapter（`requestBrowserControl`）。
 */

export interface BrowserRunTabBindingEnv {
  NEXTWORK_BROWSER_TAB_BINDING?: string;
  NEXTWORK_APP_PROFILE?: string;
}

/**
 * 是否为本轮创建独立 tab 并下发 `toolBindings.browser`。
 *
 * **显式 opt-in**：只有 `NEXTWORK_BROWSER_TAB_BINDING=1` 才开启；未设置或 `=0`
 * 时保持旧行为（共享标签页）。理由：
 * 1. 开启后每轮多一次 `/tabs/open`（约 0.2s）在关键路径上，对普通用户不划算；
 * 2. 绑定会把模型的动作钉死在某个 targetId 上，若 tab 被意外关闭，浏览器动作会
 *    直接失败而不是回落全局 tab —— 先只让 P3 测试实例（启动脚本显式注入）用，
 *    线上验证过再改默认。
 */
export const isBrowserRunTabBindingEnabled = (env: BrowserRunTabBindingEnv = process.env): boolean => {
  return (env.NEXTWORK_BROWSER_TAB_BINDING ?? '').trim() === '1';
};

/**
 * 拼 `toolBindings.browser` 的绑定对象。
 *
 * 形状必须与 runtime 的 `parseBrowserTabToolBinding` 对齐：`kind:'tab'`、
 * 非负整数 `tabId`、`target`、`profile`、`targetId`。`tabId` 只用于 UI 计数，
 * 引擎不拿它定位，所以这里固定 0；真正定位靠 `targetId`。
 */
export const buildBrowserTabBinding = (
  targetId: string,
  profile = 'openclaw',
): Record<string, unknown> => ({
  kind: 'tab',
  tabId: 0,
  target: 'host',
  profile,
  targetId,
});

/**
 * 从 `/tabs/open` 的返回里取 targetId。
 *
 * 运行时返回形如 `{ ok: true, targetId: 'ABC…', resolvedProfile: 'openclaw', … }`，
 * 也可能被包一层 `{ result: { targetId } }` 或 `{ tab: { targetId } }`；
 * 三种都认，仍取不到就返回 null（调用方放弃绑定，保持旧行为）。
 */
export const extractBrowserTabTargetId = (result: unknown): string | null => {
  const pick = (value: unknown): string | null => {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const direct = record.targetId;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    for (const key of ['result', 'tab', 'opened', 'data']) {
      const nested = pick(record[key]);
      if (nested) return nested;
    }
    return null;
  };
  return pick(result);
};
