import type { OpenClawPluginApi } from 'openclaw/plugin-sdk';

import {
  buildDingtalkAttendanceBlockReason,
  evaluateDwsAttendanceCommand,
} from './attendanceGuard';

/**
 * NextWork 钉钉考勤闸门（before_tool_call 钩子）。
 *
 * 拦的是 `exec` 里「用 dws 查**别人**考勤」的命令。判定逻辑、判定原则与事故背景
 * 全在同目录的 attendanceGuard.ts（纯函数，有单测 attendanceGuard.test.ts）；本文件只做
 * 接线：取命令 → 判定 → 拦下时把 blockReason 原样回给模型。
 *
 * 注意本目录必须自包含：应用启动时整个目录被拷到运行时的 third-party-extensions/
 * 再用 esbuild 打包，从那里出发../../src/… 根本解析不到。所以判定逻辑放在这里，
 * 而不是 src/main/libs 下——别把它「挪回」主进程源码目录，那会让插件在真实安装
 * 形态下编译失败、闸门静默失效（源码目录里却一切正常，单测全绿）。
 *
 * 为什么必须在钩子层：事故现场（线上 1.2.0，cd08febe）里模型明知「只有管理员能看
 * 别人的」，仍直接 exec 跑了 `dws attendance record get --user <同事userId>`，
 * 而钉钉对这个接口不报错、静默返回授权人本人的打卡数据，且返回体不带任何身份字段。
 * 提示词拦不住，只能在命令执行前硬拦。
 *
 * 身份来源：网关进程 env（主进程 injectDwsGuardIdentityToEnv 注入，与 dws 的 PATH
 * 注入同一处）。env 在网关启动时就固定，所以身份是一份快照——没有快照时闸门从严。
 * 不走插件 config：plugins.* 变更会触发引擎热重载并销毁重建全部 MCP 运行时
 * （gateway/config-reload-plan.ts），一个闸门的身份不值得动它。
 */

const ENV_SELF_USER_ID = 'NEXTWORK_DINGTALK_SELF_USER_ID';
const ENV_SELF_USER_NAME = 'NEXTWORK_DINGTALK_SELF_USER_NAME';

/** exec 工具的命令文本参数名：桌面端是 `command`，个别宿主用 `cmd`。 */
const commandOf = (params: unknown): string | undefined => {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return undefined;
  const record = params as Record<string, unknown>;
  const value = record.command ?? record.cmd;
  return typeof value === 'string' ? value : undefined;
};

const plugin = {
  id: 'nextwork-dingtalk-guard',
  name: 'NextWork DingTalk Attendance Guard',
  description: 'Blocks DingTalk attendance queries that target an account other than the signed-in user.',
  register(api: OpenClawPluginApi) {
    api.on('before_tool_call', (event) => {
      // 只管 exec；process 是轮询/管理已起进程，不承载新命令。
      if (event.toolName !== 'exec') {
        return;
      }
      const command = commandOf(event.params);
      if (!command) {
        return;
      }
      // 每次调用现读 env：不缓存，避免与主进程的注入时机产生偏差。
      const selfUserId = process.env[ENV_SELF_USER_ID] || '';
      const selfUserName = process.env[ENV_SELF_USER_NAME] || '';
      // 身份未知时传 null，判定层按「从严」处理：指定了目标人即拦。
      const selfIdentity = selfUserId ? { userId: selfUserId, userName: selfUserName || undefined } : null;
      const decision = evaluateDwsAttendanceCommand(command, selfIdentity);
      if (decision.action !== 'block') {
        return;
      }
      // 落一条日志：出问题时能看到「拦了什么、为什么拦」。只记目标 userId 的尾 4 位，
      // 别人的完整 userId 没必要进日志。
      api.logger.warn(
        `[dingtalk-guard] blocked dws attendance query: reason=${decision.reason}`
        + ` target=…${decision.targetUserId.slice(-4)}`,
      );
      return {
        block: true,
        blockReason: buildDingtalkAttendanceBlockReason(decision, selfIdentity),
      };
    });
  },
};

export default plugin;
