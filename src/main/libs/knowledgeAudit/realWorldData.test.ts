/**
 * 真实公开资料端到端测试（非 AI 编造用例）。
 *
 * 数据来源（均为公开可核查事实，语料正文为真实原文的精简转述）：
 *  - Windows 10 于 2015-07-29 正式发布；Windows 11 于 2021-10-05 正式发布。
 *    来源：微软官网生命周期说明、维基百科 Windows 10 / Windows 11 词条。
 *    https://en.wikipedia.org/wiki/Windows_10
 *    https://www.microsoft.com/en-us/windows/end-of-support
 *  - iPhone 15 于 2023-09-12(美)/09-13(国行) 发布；iPhone 16 于 2024-09-09 发布。
 *    来源：Apple Newsroom 官方新闻稿。
 *    https://www.apple.com/newsroom/2024/09/apple-introduces-iphone-16-and-iphone-16-plus/
 *
 * 测试意图：这两组都是「完全不同的产品，各自有真实的发布日期，日期天然不同」。
 * 领导指出的问题正是：不相关的文档仅因日期不同就被误报成冲突。
 * 因此期望：修复后的系统对这两组都【不产生冲突/版本关系】。
 *
 * 本文件不放进 knowledgeAudit 主测试套件的路径约定之外，需显式指定运行：
 *   vitest run src/main/libs/knowledgeAudit/realWorldData.test.ts
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditSourceType,
  type KnowledgeAuditSubmitBatchRequest,
  KnowledgeRelationType,
  type TianwenUploadResult,
} from '../../../shared/knowledgeAudit/constants';
import type { TianwenConfig } from '../../../shared/tianwen/constants';
import { KnowledgeAuditCoordinator } from './knowledgeAuditCoordinator';
import type { ModelJudgeInput } from './knowledgeAuditModelClient';
import { initializeKnowledgeAuditTables, KnowledgeAuditStore } from './localKnowledgeStore';

const CORPUS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/knowledgeAudit',
);
const corpus = (name: string): string => {
  const p = path.join(CORPUS_DIR, name);
  if (!fs.existsSync(p)) throw new Error(`corpus fixture missing: ${p}`);
  return p;
};

interface Harness {
  store: KnowledgeAuditStore;
  coordinator: KnowledgeAuditCoordinator;
  tempDir: string;
  modelCalls: ModelJudgeInput[];
}

const buildHarness = (): Harness => {
  const db = new Database(':memory:');
  initializeKnowledgeAuditTables(db);
  const store = new KnowledgeAuditStore(db);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-real-'));
  const modelCalls: ModelJudgeInput[] = [];
  const coordinator = new KnowledgeAuditCoordinator({
    store,
    getTianwenConfig: (): TianwenConfig => ({ apiKey: 'sk-real', kbId: 'kb-real', autoConflictCheck: true }),
    getOwnerScope: () => 'user-real',
    uploadFileToKb: vi.fn(async (): Promise<TianwenUploadResult> => ({ success: true, documentId: 'doc-real' })),
    notifyChanged: () => undefined,
    modelClient: {
      judgeRelations: vi.fn(async (inputs: ModelJudgeInput[]) => {
        modelCalls.push(...inputs);
        return inputs.map(() => null);
      }),
    } as never,
  });
  return { store, coordinator, tempDir, modelCalls };
};

const submitPair = async (h: Harness, a: string, b: string) => {
  const request: KnowledgeAuditSubmitBatchRequest = {
    filePaths: [corpus(a), corpus(b)],
    sourceType: KnowledgeAuditSourceType.Manual,
  };
  const result = await h.coordinator.submitBatch(request);
  await h.coordinator.runBatch(result.batchId);
  return h.store.listRelations({ ownerScope: 'user-real', batchId: result.batchId });
};

describe('真实公开资料：无关产品仅日期不同，不应误报冲突', () => {
  let h: Harness;
  beforeEach(() => { h = buildHarness(); });
  afterEach(() => { fs.rmSync(h.tempDir, { recursive: true, force: true }); });

  test('真实资料 1：Windows 10 (2015-07-29) vs Windows 11 (2021-10-05) → 无关系', async () => {
    const relations = await submitPair(h, 'real-win10.md', 'real-win11.md');
    console.log('[真实资料 Windows] 关系:', relations.map(r => r.relationType));
    expect(relations.filter(r => r.relationType === KnowledgeRelationType.Contradicts)).toHaveLength(0);
    expect(relations.filter(r => r.relationType === KnowledgeRelationType.Supersedes)).toHaveLength(0);
  });

  test('真实资料 2：iPhone 15 (2023-09-13) vs iPhone 16 (2024-09-09) → 无关系', async () => {
    const relations = await submitPair(h, 'real-iphone15.md', 'real-iphone16.md');
    console.log('[真实资料 iPhone] 关系:', relations.map(r => r.relationType));
    expect(relations.filter(r => r.relationType === KnowledgeRelationType.Contradicts)).toHaveLength(0);
    expect(relations.filter(r => r.relationType === KnowledgeRelationType.Supersedes)).toHaveLength(0);
  });

  test('真实资料 3（标题撞名）：Windows 11 vs iPhone 16 同为「产品发布说明」标题 → 无关系', async () => {
    // 真实知识库里不同产品常共用「产品发布说明」这类通用标题。
    // 两份内容完全无关（微软操作系统 vs 苹果手机），只是标题撞名、日期不同。
    // 这是最贴近领导所指问题的真实场景：修复前会误报成假版本演进。
    const relations = await submitPair(h, 'real-release-win11.md', 'real-release-iphone16.md');
    console.log('[真实资料 标题撞名] 关系:', relations.map(r => r.relationType));
    expect(relations.filter(r => r.relationType === KnowledgeRelationType.Contradicts)).toHaveLength(0);
    expect(relations.filter(r => r.relationType === KnowledgeRelationType.Supersedes)).toHaveLength(0);
  });
});
