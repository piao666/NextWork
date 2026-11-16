/**
 * L2 laya 判档腿外测（真实 systemone 测试网关，只读诊断，不改任何状态）。
 * 背景（2026-11-15）：安装包实测「北京今天天气如何」新框判 qa:knowledge/complex（kimi）、
 * 老框带「你好」历史判 chitchat/simple（deepseek）——跨两档漂移。本轮外测验证：
 *   P0  buildL2LayaPayload 不再重复「任务：」前缀（审计 §5.3）
 *   P1-2 complex criteria 把「单一事实查询」反例写具体（天气/汇率/时间/股价）
 *   P1-3 历史段 label 降级为「[指代上下文…不参与本轮判类判档]」（本测只验证形态）
 *   P2  payload 显式 temperature=0.1，同一输入两次判定应稳定
 */
import { describe, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  callL2LayaTierClassification,
  readL2LayaCallConfig,
} from '../src/main/libs/agentEngine/layaTierChain';

const KEY = fs
  .readFileSync(path.resolve(__dirname, '../.work/l2-chain/New_api_key.txt'), 'utf8')
  .trim();

const probeEnv = {
  ...(process.env as Record<string, string | undefined>),
  COWORK_L2_LAYA_ENDPOINT: 'https://model-api-test.maas.com.cn/v1/systemone',
  COWORK_L2_LAYA_MODEL: 'xjyh-jev-1.1',
  COWORK_L2_LAYA_API_KEY: KEY,
} as Record<string, string | undefined>;

const probeConfig = readL2LayaCallConfig(probeEnv);

const CASES: ReadonlyArray<{ name: string; taskText: string; expectNote: string }> = [
  {
    name: '新框-天气独立问',
    taskText: '任务：北京今天天气如何',
    expectNote: '期望 no longer complex（P1-2 单一事实反例）；category=qa:knowledge',
  },
  {
    name: '老框-天气带寒暄历史',
    taskText:
      '任务：北京今天天气如何\n[指代上下文，仅供理解指代与任务延续，不参与本轮判类判档] 你好',
    expectNote: '期望不被历史压成 chitchat（P1-3）；category=qa:knowledge',
  },
  {
    name: '问候',
    taskText: '任务：你好',
    expectNote: '期望 chitchat/simple（回归基准）',
  },
];

// 外测探针默认跳过：真打 systemone 测试网关会消耗配额，且 key 位于 .work（不入库）。
// 需要（人工/验收）外测时：COWORK_L2_OUTERPROBE=1 npx vitest run tests/laya-tier-outerprobe.test.ts
const d = process.env.COWORK_L2_OUTERPROBE === '1' ? describe : describe.skip;

d('L2 laya 判档腿外测 · 直接 callL2 ±decision 细节', () => {
  test('config 加载自检', () => {
    // eslint-disable-next-line no-console
    console.log('[outerprobe] config =', JSON.stringify({
      endpoint: probeConfig?.endpoint,
      model: probeConfig?.model,
      apiKeyLen: probeConfig?.apiKey?.length ?? 0,
    }));
  });

  for (let round = 1; round <= 2; round += 1) {
    for (const c of CASES) {
      test(`${c.name} · 第${round}次`, { timeout: 30_000 }, async () => {
        const decision = await callL2LayaTierClassification({
          taskText: c.taskText,
          config: probeConfig!,
          timeoutMs: 15_000,
        });
        // eslint-disable-next-line no-console
        console.log(
          `[outerprobe] ${c.name} #${round} <- ${c.expectNote}\n` +
            JSON.stringify(decision, null, 1),
        );
      });
    }
  }
});
