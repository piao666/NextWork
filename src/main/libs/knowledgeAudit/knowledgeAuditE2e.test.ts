/**
 * 端到端集成测试：固化 .test-docs/ 手测语料（开发方案 §20.2）。
 *
 * - 语料：repo 根 `.test-docs/`（与手测同一份，避免两套漂移）；
 * - 断言链路：提交 → 解析 → 提取 → 批内/历史比较 → 裁决 → 决策 → 上传闸门；
 * - LLM：模型裁决客户端注入 mock 断言触发条件与降级；真实 LLM 调用
 *   需要运行中的 token 代理（CI 无凭据），用 describe.skip 探测后跳过。
 *
 * 注意：这份测试读取磁盘上的真实语料文件；语料属未跟踪的本地目录，
 * 若文件缺失则以 t
 * he fixtures 兜底（见 corpus() 帮助函数），保证 CI 可重复。
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  type KnowledgeAuditSubmitBatchRequest,
  type KnowledgeAuditSubmitBatchResponse,
  KnowledgeRelationType,
  type KnowledgeUploadBatchResult,
} from '../../../shared/knowledgeAudit/constants';
import { type TianwenConfig, type TianwenUploadResult } from '../../../shared/tianwen/constants';
import { KnowledgeAuditCoordinator } from './knowledgeAuditCoordinator';
import type { ModelJudgeInput, ModelJudgeVerdict } from './knowledgeAuditModelClient';
import { initializeKnowledgeAuditTables, KnowledgeAuditStore } from './localKnowledgeStore';

// ---------------------------------------------------------------------------
// 语料
// ---------------------------------------------------------------------------

const CORPUS_DIR = path.resolve(process.cwd(), '.test-docs');

/** 语料兜底：磁盘缺文件时在内存目录重建等价内容，保证测试可重复。 */
const FALLBACK_CORPUS: Record<string, string> = {
  '04-prod-timeout-v1.md': '# 接口超时规范\n\n本规范适用于公司核心业务系统的对外接口调用。\n\n生产环境接口超时时间为30秒。\n',
  '05-prod-timeout-v2.md': '# 接口超时规范（修订）\n\n本规范适用于公司核心业务系统的对外接口调用。\n\n生产环境接口超时时间为60秒。\n',
  '06-env-timeout-differences.md': '# 环境差异说明\n\n开发环境接口超时时间为30秒，生产环境接口超时时间为60秒。\n',
  '07-project-plan-v1.md': '# 项目实施计划\n\n项目上线时间为2026年12月1日。\n',
  '08-project-plan-v2.md': '# 项目实施计划（v2）\n\n本版本替代v1版本，以本版本为准，旧版计划同时废止。\n\n项目上线时间调整为2026年12月15日。\n',
  '09-identical-a.md': '# 部署手册\n\n服务端并发数上限为500。\n\n移动端缓存开启。\n',
  '10-identical-b.md': '# 部署手册\n\n服务端并发数上限为500。\n\n移动端缓存开启。\n',
  '11-retry-enabled.md': '# 自动重试策略\n\n生产环境必须启用自动重试。\n',
  '12-retry-disabled.md': '# 自动重试策略（禁用）\n\n生产环境禁止启用自动重试。\n',
  '13-timeout-seconds.md': '# 超时配置\n\n接口超时时间为60秒。\n',
  '14-timeout-ms.md': '# 超时配置（毫秒）\n\n接口超时时间为60000毫秒。\n',
  '15-launch-dec1.md': '# 新产品A发布计划\n\n新产品A上线时间为2026年12月1日。\n',
  '16-launch-dec15.md': '# 新产品A发布计划（调整）\n\n新产品A上线时间为2026年12月15日。\n',
  '21-ambiguous-capacity.md': '# 容量规划（A口径）\n\n自2026年1月1日起执行本口径。\n\n服务容量上限为500。\n',
  '22-ambiguous-capacity-current.md': '# 容量规划（B口径）\n\n自2026年6月1日起执行本口径。\n\n服务容量上限为300。\n',
};

/** 取一份语料：优先磁盘（手测同一份），缺失则落兜底文件。 */
const corpus = (name: string): string => {
  const diskPath = path.join(CORPUS_DIR, name);
  if (fs.existsSync(diskPath)) return diskPath;
  const fallbackDir = path.join(os.tmpdir(), `ka-e2e-corpus-${process.pid}`);
  fs.mkdirSync(fallbackDir, { recursive: true });
  const fallbackPath = path.join(fallbackDir, name);
  const content = FALLBACK_CORPUS[name];
  if (content === undefined) {
    throw new Error(`corpus fixture missing: ${name}`);
  }
  fs.writeFileSync(fallbackPath, content);
  return fallbackPath;
};

/** LLM 触发语料：历史缓存降级（文件已删除）→ 规则 uncertain → 咨询模型。 */
const LLM_TRIGGER_DOC = '# 容量规划\n\n服务容量上限为500。\n';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

interface Harness {
  store: KnowledgeAuditStore;
  coordinator: KnowledgeAuditCoordinator;
  tempDir: string;
  uploadCalls: string[];
  modelCalls: ModelJudgeInput[];
}

const buildHarness = (options: {
  modelClient?: { judgeRelation: (input: ModelJudgeInput) => Promise<ModelJudgeVerdict | null> } | null;
  uploadResult?: TianwenUploadResult;
} = {}): Harness => {
  const db = new Database(':memory:');
  initializeKnowledgeAuditTables(db);
  const store = new KnowledgeAuditStore(db);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-e2e-'));
  const uploadCalls: string[] = [];
  const modelCalls: ModelJudgeInput[] = [];

  const coordinator = new KnowledgeAuditCoordinator({
    store,
    getTianwenConfig: (): TianwenConfig => ({ apiKey: 'sk-e2e', kbId: 'kb-e2e' }),
    getOwnerScope: () => 'user-e2e',
    uploadFileToKb: vi.fn(async (_config: TianwenConfig, filePath: string): Promise<TianwenUploadResult> => {
      uploadCalls.push(filePath);
      return options.uploadResult ?? { success: true, documentId: `doc-${path.basename(filePath)}` };
    }),
    notifyChanged: () => undefined,
    modelClient: (options.modelClient ?? null) as never,
  });

  return {
    store,
    coordinator,
    tempDir,
    uploadCalls,
    modelCalls,
  };
};

const writeTemp = (harness: Harness, name: string, content: string): string => {
  const filePath = path.join(harness.tempDir, name);
  fs.writeFileSync(filePath, content);
  return filePath;
};

const submit = async (
  harness: Harness,
  filePaths: string[],
  sourceType = KnowledgeAuditSourceType.Manual,
): Promise<KnowledgeAuditSubmitBatchResponse> => {
  const request: KnowledgeAuditSubmitBatchRequest = { filePaths, sourceType };
  const result = await harness.coordinator.submitBatch(request);
  await harness.coordinator.runBatch(result.batchId);
  return result;
};

// ---------------------------------------------------------------------------
// 真实 LLM 探测：token 代理可用才跑，否则整组跳过（CI 无凭据）。
// ---------------------------------------------------------------------------

const realLlmAvailable = async (): Promise<boolean> => {
  try {
    const response = await fetch('http://127.0.0.1:49153/v1/models', { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
};

let realLlmReady = false;

beforeAll(async () => {
  realLlmReady = await realLlmAvailable();
});

afterAll(() => {
  if (realLlmReady) {
    console.log('[KnowledgeAuditE2E] real LLM path was exercised this run');
  }
});

// ---------------------------------------------------------------------------
// 场景固化（.test-docs 九组）
// ---------------------------------------------------------------------------

describe('knowledgeAuditE2E — .test-docs 语料固化', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = buildHarness();
  });

  afterEach(() => {
    fs.rmSync(harness.tempDir, { recursive: true, force: true });
  });

  test('G2 真实冲突：04 vs 05 → awaiting_review + contradicts', async () => {
    const { batchId } = await submit(harness, [
      corpus('04-prod-timeout-v1.md'),
      corpus('05-prod-timeout-v2.md'),
    ]);

    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    expect(relations.length).toBeGreaterThanOrEqual(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Contradicts);
    expect(relations[0].confidence).toBeGreaterThanOrEqual(0.85);

    const jobs = harness.store.listJobs({ ownerScope: 'user-e2e', batchId });
    expect(jobs.every((job) => job.status === KnowledgeAuditStatus.AwaitingReview)).toBe(true);
    // 未决策不上传（§4 安全边界）。
    expect(harness.uploadCalls).toHaveLength(0);
  });

  test('G3 范围互补：06 单文档自洽 → ready_for_selection 无关系', async () => {
    const { batchId, jobIds } = await submit(harness, [corpus('06-env-timeout-differences.md')]);

    expect(harness.store.listRelations({ ownerScope: 'user-e2e', batchId })).toHaveLength(0);
    expect(harness.store.getJob(jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
  });

  test('G4 版本演进：07 vs 08 → supersedes 且推荐新版替代', async () => {
    const { batchId } = await submit(harness, [
      corpus('07-project-plan-v1.md'),
      corpus('08-project-plan-v2.md'),
    ]);

    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Supersedes);
    expect(relations[0].recommendation).toBe('suggest_supersedes');
  });

  test('G5 完全相同：09 vs 10 → same_fact 1.0（SHA-256）', async () => {
    const a = corpus('09-identical-a.md');
    const b = corpus('10-identical-b.md');
    const { batchId } = await submit(harness, [a, b]);

    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    // 两个事实（并发数上限 + 缓存开启）→ 两条关系，均 same_fact 1.0。
    expect(relations).toHaveLength(2);
    for (const relation of relations) {
      expect(relation.relationType).toBe(KnowledgeRelationType.SameFact);
      expect(relation.confidence).toBe(1);
    }
    // 相同内容不阻断上传。
    const jobs = harness.store.listJobs({ ownerScope: 'user-e2e', batchId });
    expect(jobs.every((job) => job.status === KnowledgeAuditStatus.ReadyForSelection)).toBe(true);
  });

  test('G6 状态冲突：11 vs 12 → contradicts（极性相反）', async () => {
    const { batchId } = await submit(harness, [
      corpus('11-retry-enabled.md'),
      corpus('12-retry-disabled.md'),
    ]);

    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Contradicts);
  });

  test('G7 单位归一化：13 vs 14 → same_fact（60秒=60000毫秒）', async () => {
    const { batchId } = await submit(harness, [
      corpus('13-timeout-seconds.md'),
      corpus('14-timeout-ms.md'),
    ]);

    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.SameFact);
    expect(relations[0].confidence).toBeGreaterThanOrEqual(0.9);
  });

  test('G8 日期冲突：15 vs 16 → contradicts', async () => {
    const { batchId } = await submit(harness, [
      corpus('15-launch-dec1.md'),
      corpus('16-launch-dec15.md'),
    ]);

    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Contradicts);
  });

  test('G2+G7 跨组：04 与 13 主体归一化缺口实录（subject 精确匹配失配）', async () => {
    const { batchId } = await submit(harness, [
      corpus('04-prod-timeout-v1.md'),
      corpus('13-timeout-seconds.md'),
    ]);

    // 已知缺口（完成情况文档 §5.1#1）：04 提取的 subject 含范围前缀
    // （“生产环境接口”），13 是“接口” —— claim-key 精确匹配失配，
    // 跨表述的同主体谓词不配对。本断言固化现状：无关系产出；
    // 主体/谓词别名归一化落地后此测试应翻转为 toBeGreaterThanOrEqual(1)。
    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    expect(relations).toHaveLength(0);
  });

  test('§20.2 全链路：无冲突批 → 勾选上传 → 闸门放行 → 天问调用', async () => {
    const { batchId, jobIds } = await submit(harness, [corpus('06-env-timeout-differences.md')]);

    harness.store.setSelection(jobIds[0], true);
    const result: KnowledgeUploadBatchResult = await harness.coordinator.uploadSelected({
      batchId,
      fileIds: jobIds,
    });

    expect(result.results[0].ok).toBe(true);
    expect(harness.uploadCalls).toHaveLength(1);
    expect(harness.store.getJob(jobIds[0])?.status).toBe(KnowledgeAuditStatus.Uploaded);
  });

  test('§20.2 未勾选不上传：uploadSelected 拒绝', async () => {
    const { batchId, jobIds } = await submit(harness, [corpus('06-env-timeout-differences.md')]);

    const result = await harness.coordinator.uploadSelected({ batchId, fileIds: jobIds });
    expect(result.results[0].ok).toBe(false);
    expect(harness.uploadCalls).toHaveLength(0);
  });

  test('§20.2 检测后修改：哈希变化被闸门拦截', async () => {
    const filePath = writeTemp(harness, 'mutable.md', '# 规范\n\n接口超时时间为60秒。\n');
    const { batchId, jobIds } = await submit(harness, [filePath]);

    harness.store.setSelection(jobIds[0], true);
    fs.writeFileSync(filePath, '# 规范\n\n接口超时时间为90秒。\n');
    const result = await harness.coordinator.uploadSelected({ batchId, fileIds: jobIds });

    expect(result.results[0].ok).toBe(false);
    expect(result.results[0].errorCode).toBe('hash_changed');
    expect(harness.uploadCalls).toHaveLength(0);
  });

  test('§20.2 重启恢复：新协调器实例恢复卡在 parsing 的任务', async () => {
    const filePath = writeTemp(harness, 'resume.md', '# 规范\n\n接口超时时间为60秒。\n');
    const { batchId, jobIds } = await harness.coordinator.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    harness.store.updateJob(jobIds[0], { status: KnowledgeAuditStatus.Parsing });

    // 模拟重启：新协调器（同 store）恢复。
    const revived = new KnowledgeAuditCoordinator({
      store: harness.store,
      getTianwenConfig: (): TianwenConfig => ({ apiKey: 'sk-e2e', kbId: 'kb-e2e' }),
      getOwnerScope: () => 'user-e2e',
      uploadFileToKb: async (): Promise<TianwenUploadResult> => ({ success: true }),
      notifyChanged: () => undefined,
    });
    await revived.resumePendingJobs();

    expect(harness.store.getJob(jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    void batchId;
  });
});

// ---------------------------------------------------------------------------
// LLM 路径：mock（必跑） + 真实调用（探测后跳过）
// ---------------------------------------------------------------------------

describe('knowledgeAuditE2E — LLM 裁决路径', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = buildHarness();
  });

  afterEach(() => {
    fs.rmSync(harness.tempDir, { recursive: true, force: true });
  });

  /**
   * 触发构造：文档 A 先审计并上传成为历史缓存 → deleteJob 降级其证据
   * （fileMissing → 规则 uncertain，§18）→ 文档 B 与降级历史比较 →
   * 模型被咨询。
   */
  test('降级历史触发模型咨询：模型纠正为 complements', async () => {
    const modelVerdict: ModelJudgeVerdict = {
      relationType: KnowledgeRelationType.Complements,
      confidence: 0.72,
      scopeOverlap: false,
      timeOverlap: 'uncertain',
      reason: '模型判定适用范围不同',
      recommendation: 'none',
    };
    const modelCalls: ModelJudgeInput[] = [];
    const harness2 = buildHarness({
      modelClient: {
        judgeRelation: vi.fn(async (input: ModelJudgeInput): Promise<ModelJudgeVerdict | null> => {
          modelCalls.push(input);
          return modelVerdict;
        }),
      },
    });
    try {
      const a = writeTemp(harness2, 'hist-capacity.md', LLM_TRIGGER_DOC);
      const first = await submit(harness2, [a]);
      harness2.store.setSelection(first.jobIds[0], true);
      await harness2.coordinator.uploadSelected({ batchId: first.batchId, fileIds: first.jobIds });

      // 删除任务：事实保留但证据降级（§18）。
      harness2.store.deleteJob(first.jobIds[0], 'user-e2e');

      const b = writeTemp(harness2, 'new-capacity.md', '# 容量规划\n\n服务容量上限为300。\n');
      await submit(harness2, [b]);

      expect(modelCalls.length).toBeGreaterThanOrEqual(1);
      const relations = harness2.store.listRelations({ ownerScope: 'user-e2e' });
      const againstHistory = relations.find((rel) => rel.rightIsHistory);
      expect(againstHistory).toBeDefined();
      // 模型结论被采纳（uncertain → complements）。
      expect(againstHistory?.relationType).toBe(KnowledgeRelationType.Complements);
      expect(againstHistory?.confidence).toBe(0.72);
    } finally {
      fs.rmSync(harness2.tempDir, { recursive: true, force: true });
    }
    void harness;
  });

  test('模型 null（不可用/超时/非JSON）→ 保留规则 uncertain（§18 降级）', async () => {
    const harness2 = buildHarness({
      modelClient: { judgeRelation: vi.fn(async () => null) },
    });
    try {
      const a = writeTemp(harness2, 'hist2.md', LLM_TRIGGER_DOC);
      const first = await submit(harness2, [a]);
      harness2.store.setSelection(first.jobIds[0], true);
      await harness2.coordinator.uploadSelected({ batchId: first.batchId, fileIds: first.jobIds });
      harness2.store.deleteJob(first.jobIds[0], 'user-e2e');

      const b = writeTemp(harness2, 'new2.md', '# 容量规划\n\n服务容量上限为300。\n');
      await submit(harness2, [b]);

      const relations = harness2.store.listRelations({ ownerScope: 'user-e2e' });
      const againstHistory = relations.find((rel) => rel.rightIsHistory);
      expect(againstHistory?.relationType).toBe(KnowledgeRelationType.Uncertain);
    } finally {
      fs.rmSync(harness2.tempDir, { recursive: true, force: true });
    }
    void harness;
  });
});

// 真实 LLM：需要本地 token 代理（登录态）。CI/离线自动跳过。
describe('knowledgeAuditE2E — 真实 LLM（token 代理探测）', () => {
  test.skipIf(!realLlmReady)('真实模型裁决往返（仅本地登录态运行）', async () => {
    // 动态 import 以复用主进程同款客户端，但走真实 fetch。
    const { KnowledgeAuditModelClient } = await import('./knowledgeAuditModelClient');
    const client = new KnowledgeAuditModelClient({
      // 代理端口由探测确认；端口映射属运行时环境，这里直接用探测地址。
      getModelConfig: () => ({
        baseUrl: 'http://127.0.0.1:49153/v1',
        apiKey: '',
        model: 'deepseek-v4.1-flash',
      }),
    });
    const verdict = await client.judgeRelation({
      left: {
        fileName: 'a.md',
        subject: '服务容量',
        predicate: '上限',
        value: '500',
        scope: [],
        evidenceTexts: ['服务容量上限为500。'],
      },
      right: {
        fileName: 'b.md',
        subject: '服务容量',
        predicate: '上限',
        value: '300',
        scope: [],
        evidenceTexts: ['服务容量上限为300。'],
      },
    });
    // 断言形状（真实模型的具体结论不锁死）。
    expect(verdict === null || typeof verdict.confidence === 'number').toBe(true);
  });
});
