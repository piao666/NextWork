import type { OpenClawPluginApi } from 'openclaw/plugin-sdk';

import { appendAudit, decideGuard, type GuardCtx, type GuardToolEvent } from './guard-core';

/**
 * NextWork 要求台账守卫（before_tool_call 钩子，P2.0a/2.0b）。
 *
 * 职责（判定逻辑在同目录 guard-core.ts，纯函数有单测 tests/requirements-guard.test.ts）：
 *  1. requirements_* 工具：用网关可信 ctx.sessionKey / ctx.workspaceDir 覆写注入身份；
 *     缺失身份 fail-closed block；模型自填身份与可信上下文不一致 block（伪造反例）。
 *  2. exec 解析 office 源文件：仅审计（guard-audit.jsonl），供绕过监测器消费；
 *     硬拦截待 extractionIntent 信号接线+反例验证后另行启用（规划 v2 §2.0a）。
 *
 * 本目录必须自包含（启动时整目录拷到运行时 third-party-extensions 再 esbuild 打包），
 * 判定逻辑放这里而非 src/main/libs——挪回主进程目录会让真实安装形态编译失败、守卫静默失效。
 */
const plugin = {
  id: 'nextwork-requirements-guard',
  name: 'NextWork Requirements Guard',
  description: 'Trusted session-identity injection for requirements ledger tools; bypass audit for office-source parsing.',
  register(api: OpenClawPluginApi) {
    api.on('before_tool_call', (event: GuardToolEvent, rawCtx: GuardCtx) => {
      const ctx: GuardCtx = { ...rawCtx };
      if (!ctx.workspaceDir && ctx.sessionKey) {
        try {
          const entry = (api.runtime as unknown as { session?: { getSessionEntry?: (p: { sessionKey: string }) => { cwd?: string } | undefined } })?.session?.getSessionEntry?.({ sessionKey: ctx.sessionKey });
          if (entry?.cwd) ctx.workspaceDir = entry.cwd;
        } catch { /* 观测降级：fallback 审计仍落 */ }
      }
      const decision = decideGuard(event, ctx);
      if (decision.audit) appendAudit(ctx.workspaceDir, decision.audit);
      if (decision.action === 'block') {
        api.logger.warn(`[requirements-guard] blocked ${event.toolName}: ${decision.blockReason}`);
        return { block: true, blockReason: decision.blockReason };
      }
      if (decision.action === 'mutate') {
        return { params: decision.params };
      }
      return undefined;
    });
  },
};

export default plugin;