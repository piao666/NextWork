import { app } from 'electron';
import os from 'os';

import { APP_ID, APP_NAME, APP_PROFILE, PRODUCT_NAME } from '../appConstants';
import {
  getAppBackendBaseUrl,
  getServerApiBaseUrl,
  isEnterpriseAuthTestMode,
  isTestModeEnabled,
} from '../libs/endpoints';
import type {
  CoworkSessionDiagnosticsArtifactEntry,
  CoworkSessionDiagnosticsEvidenceCollection,
} from './types';

/**
 * 运行环境证据：这个包是**哪个身份的进程、把请求打到了哪些域名**。
 *
 * 为什么必须随包走（2026-10-13 现场）：会话里只有一句「模型凭证未同步成功」，
 * 而真因在会话之外 —— test 包（NextWork Test / userData NextWorkTest）的渲染进程
 * 把 `enterprise/logo` 打到了生产域名 nextclaw-server.maas.com.cn，401 → 强制登出
 * → 主进程凭证清空 → 定时任务没有 key。整条链路只能靠从日志里反推「主进程用 test、
 * 渲染进程用 prod」两套口径打架，绕了十几轮。环境证据把这件事变成一次 grep：
 * `environment.json` 里 profile / endpoints 两段直接对比，谁的身份、打哪个域名一目了然。
 *
 * 与环境变量一样，**只收白名单**：token / apiKey / 代理口令都可能出现在进程环境里，
 * 黑名单漏一个就是一个外泄面。下面的 ENV_KEYS 是唯一入口，新增要走这里显式加。
 */

/** 允许随包带走的环境变量：全是「决定连哪套后端」的非敏感项。 */
const ENV_KEYS: readonly string[] = [
  'NEXTWORK_API_ENV',
  'NEXTWORK_APP_PROFILE',
  'NEXTWORK_OPENCLAW_BASE_DIR',
  'NODE_ENV',
  'LANG',
  'LC_ALL',
  'TZ',
];

const ARCHIVE_NAME = 'environment.json';

/** 白名单取环境变量（导出给测试断言「不夹带敏感变量」）。 */
export const readEnvironmentVariables = (): Record<string, string> => {
  const picked: Record<string, string> = {};
  for (const key of ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === 'string' && value.length > 0) picked[key] = value;
  }
  return picked;
};

/**
 * 端点判定的当前结果。调用的是**主进程**那套解析（libs/endpoints.ts），所以这里
 * 反映的是主进程的口径；渲染进程有自己的那份（renderer/services/endpoints.ts），
 * 它的一致性靠 `[Endpoints]` 日志核对 —— 两边曾经不一致，那次就是这么查出来的。
 */
const readEndpoints = (): Record<string, unknown> => {
  const endpoints: Record<string, unknown> = {};
  const probes: Array<[string, () => unknown]> = [
    ['isTestMode', () => isTestModeEnabled()],
    ['isEnterpriseAuthTestMode', () => isEnterpriseAuthTestMode()],
    ['appBackendBaseUrl', () => getAppBackendBaseUrl()],
    ['serverApiBaseUrl', () => getServerApiBaseUrl()],
  ];

  for (const [name, probe] of probes) {
    try {
      endpoints[name] = probe();
    } catch (error) {
      endpoints[name] = `<failed: ${error instanceof Error ? error.message : 'unknown'}>`;
    }
  }
  return endpoints;
};

export function collectEnvironmentEvidence(): CoworkSessionDiagnosticsEvidenceCollection {
  const entries: CoworkSessionDiagnosticsArtifactEntry[] = [];

  try {
    const payload = {
      capturedAt: new Date().toISOString(),
      profile: {
        appProfile: APP_PROFILE,
        appName: APP_NAME,
        productName: PRODUCT_NAME,
        appId: APP_ID,
      },
      runtime: {
        platform: process.platform,
        arch: process.arch,
        osRelease: os.release(),
        appVersion: app.getVersion(),
        isPackaged: app.isPackaged,
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
      },
      paths: {
        userData: app.getPath('userData'),
        execPath: process.execPath,
        resourcesPath: process.resourcesPath,
        logs: app.getPath('logs'),
      },
      env: readEnvironmentVariables(),
      endpoints: readEndpoints(),
    };

    const content = `${JSON.stringify(payload, null, 2)}\n`;
    entries.push({ archiveName: ARCHIVE_NAME, content });
    return {
      entries,
      sections: [{
        name: 'environment',
        status: 'ok',
        rows: 1,
        bytes: Buffer.byteLength(content, 'utf8'),
      }],
    };
  } catch (error) {
    // 环境证据是**辅助**信息：采不到不该让整个导出失败，但必须在 manifest 里
    // 留一条 failed，否则「没采集到」和「没去采集」读起来一模一样。
    return {
      entries,
      sections: [{
        name: 'environment',
        status: 'failed',
        reason: error instanceof Error ? error.message : 'environment evidence collection failed',
      }],
    };
  }
}