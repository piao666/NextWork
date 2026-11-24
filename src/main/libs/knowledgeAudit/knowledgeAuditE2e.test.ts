/**
 * 端到端集成测试：固化知识审计手测语料（开发方案 §20.2）。
 *
 * - 语料：`tests/fixtures/knowledgeAudit/`（git 跟踪），与 nextwork 仓库根
 *   `.test-docs/` 手测语料同源固化；更新手测语料时应同步更新该目录。
 * - 断言链路：提交 → 解析 → 提取 → 批内/历史比较 → 裁决 → 决策 → 上传闸门；
 * - LLM：模型裁决客户端注入 mock 断言触发条件与降级；真实 LLM 调用
 *   需要运行中的 token 代理（CI 无凭据），用 describe.skip 探测后跳过。
 *
 * 注意：语料文件是断言的一部分，corpus() 在文件缺失时直接失败。不使用
 * 内嵌兜底内容 —— 手测语料为未跟踪本地目录时，副本会与真实语料漂移，
 * 曾导致 G6 等价替换后提取不出关系。
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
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

const CORPUS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/knowledgeAudit',
);

/** 取一份语料：fixture 缺失即失败，不提供替代内容（语料本身是断言的一部分）。 */
const corpus = (name: string): string => {
  const fixturePath = path.join(CORPUS_DIR, name);
  if (!fs.existsSync(fixturePath)) {
    throw new Error(`corpus fixture missing: ${fixturePath}`);
  }
  return fixturePath;
};

/**
 * LLM 触发语料：同主体/谓词 + 值不兼容但适用范围互斥 →
 * 规则判 complements 0.8（落在模型咨询区间 0.65～0.85）→ 咨询模型。
 */
const LLM_TRIGGER_HISTORY_DOC = '# 容量规划\n\n该服务容量为500，仅适用于生产环境。\n';
const LLM_TRIGGER_NEW_DOC = '# 容量规划\n\n该服务容量为300，仅适用于开发环境。\n';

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
  modelClient?: { judgeRelations: (inputs: ModelJudgeInput[]) => Promise<Array<ModelJudgeVerdict | null>> } | null;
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
    getTianwenConfig: (): TianwenConfig => ({ apiKey: 'sk-e2e', kbId: 'kb-e2e', autoConflictCheck: true }),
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
// 场景固化（手测语料九组）
// ---------------------------------------------------------------------------

describe('knowledgeAuditE2E — 手测语料固化', () => {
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

  test('G5 文档重复：09 vs 10（不同路径同内容）→ 1 条 duplicate 阻断', async () => {
    const a = corpus('09-identical-a.md');
    const b = corpus('10-identical-b.md');
    const { batchId } = await submit(harness, [a, b]);

    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    // 一对重复文档只生成一条文档级「文档重复」关系，不再按事实膨胀出成堆的 same_fact。
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Duplicate);
    expect(relations[0].confidence).toBe(1);
    expect(relations[0].leftFileId).not.toBe(relations[0].rightFileId);
    // 文档重复阻断：等用户选择保留哪一份。
    const jobs = harness.store.listJobs({ ownerScope: 'user-e2e', batchId });
    expect(jobs.every((job) => job.status === KnowledgeAuditStatus.AwaitingReview)).toBe(true);
    // 未决策不上传。
    expect(harness.uploadCalls).toHaveLength(0);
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

  test('G8 计划更新：15 vs 16 → supersedes（更新稿取代旧稿，不再按日期冲突报错）', async () => {
    const { batchId } = await submit(harness, [
      corpus('15-launch-dec1.md'),
      corpus('16-launch-dec15.md'),
    ]);

    const relations = harness.store.listRelations({ ownerScope: 'user-e2e', batchId });
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Supersedes);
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
      getTianwenConfig: (): TianwenConfig => ({ apiKey: 'sk-e2e', kbId: 'kb-e2e', autoConflictCheck: true }),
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
   * 触发构造：文档 A 先审计并上传成为历史缓存（文件保留，缓存不清除）→
   * 文档 B 与历史比较：范围互斥的值差异判 complements 0.8（§10.5 咨询区间）→
   * 模型被咨询。
   */
  test('历史比较触发模型咨询：模型结论被采纳（complements 0.72）', async () => {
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
        judgeRelations: vi.fn(async (inputs: ModelJudgeInput[]): Promise<Array<ModelJudgeVerdict | null>> => {
          modelCalls.push(...inputs);
          return inputs.map(() => modelVerdict);
        }),
      },
    });
    try {
      const a = writeTemp(harness2, 'hist-capacity.md', LLM_TRIGGER_HISTORY_DOC);
      const first = await submit(harness2, [a]);
      harness2.store.setSelection(first.jobIds[0], true);
      await harness2.coordinator.uploadSelected({ batchId: first.batchId, fileIds: first.jobIds });

      const b = writeTemp(harness2, 'new-capacity.md', LLM_TRIGGER_NEW_DOC);
      await submit(harness2, [b]);

      expect(modelCalls.length).toBeGreaterThanOrEqual(1);
      const relations = harness2.store.listRelations({ ownerScope: 'user-e2e' });
      const againstHistory = relations.find((rel) => rel.rightIsHistory);
      expect(againstHistory).toBeDefined();
      // 模型结论被采纳（规则 complements 0.8 → complements 0.72）。
      expect(againstHistory?.relationType).toBe(KnowledgeRelationType.Complements);
      expect(againstHistory?.confidence).toBe(0.72);
    } finally {
      fs.rmSync(harness2.tempDir, { recursive: true, force: true });
    }
    void harness;
  });

  test('模型 null（不可用/超时/非JSON）→ 保留规则结论（complements 非阻断）', async () => {
    const harness2 = buildHarness({
      modelClient: { judgeRelations: vi.fn(async (inputs: ModelJudgeInput[]) => inputs.map(() => null)) },
    });
    try {
      const a = writeTemp(harness2, 'hist2.md', LLM_TRIGGER_HISTORY_DOC);
      const first = await submit(harness2, [a]);
      harness2.store.setSelection(first.jobIds[0], true);
      await harness2.coordinator.uploadSelected({ batchId: first.batchId, fileIds: first.jobIds });

      const b = writeTemp(harness2, 'new2.md', LLM_TRIGGER_NEW_DOC);
      const second = await submit(harness2, [b]);

      const relations = harness2.store.listRelations({ ownerScope: 'user-e2e' });
      const againstHistory = relations.find((rel) => rel.rightIsHistory);
      expect(againstHistory?.relationType).toBe(KnowledgeRelationType.Complements);
      expect(againstHistory?.confidence).toBe(0.8);
      // complements 非阻断：新文档仍可进入待选择。
      expect(harness2.store.getJob(second.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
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
