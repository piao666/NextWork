// 回归测试：无关项目撞标题导致的日期误报。
// 两份内容毫不相干的项目文档，只要标题主题相同（如都叫「项目计划」）且都有
// 「上线时间」但日期不同，旧逻辑会误报成版本演进(supersedes)或日期冲突
// (contradicts)。本用例锁定修复：这类文档不应产生任何告警关系。
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditSourceType,
  type TianwenConfig,
  type TianwenUploadResult,
} from '../../../shared/knowledgeAudit/constants';
import { KnowledgeAuditCoordinator } from './knowledgeAuditCoordinator';
import { initializeKnowledgeAuditTables, KnowledgeAuditStore } from './localKnowledgeStore';

describe('冲突误报回归：无关项目同标题主题不应判为冲突或版本演进', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;
  let tempDir: string;
  let coordinator: KnowledgeAuditCoordinator;
  const tianwenConfig: TianwenConfig = { apiKey: 'sk-test', kbId: 'kb-1', autoConflictCheck: true };

  const writeFile = (name: string, content: string): string => {
    const filePath = path.join(tempDir, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  beforeEach(() => {
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-bug-'));
    coordinator = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => tianwenConfig,
      getOwnerScope: () => 'user-bug',
      uploadFileToKb: vi.fn(async (_c: TianwenConfig, filePath: string): Promise<TianwenUploadResult> => ({
        success: true,
        documentId: `doc-${path.basename(filePath)}`,
      })),
      notifyChanged: () => {},
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    db.close();
  });

  test('两份标题主题相同但内容无关的项目文档不应产生 supersedes', async () => {
    // 两份都叫「项目计划」，但一份是甲公司预算、一份是乙公司采购，
    // 内容毫无关联，只是恰好都有「上线时间」且日期不同。
    const a = writeFile('a.md', [
      '# 项目计划',
      '',
      '甲公司年度预算项目计划，预算金额 100 万元。',
      '',
      '项目上线时间为2026年1月10日。',
      '',
      '负责人为张三，采购办公设备。',
    ].join('\n'));
    const b = writeFile('b.md', [
      '# 项目计划',
      '',
      '乙公司服务器采购项目计划，采购服务器 50 台。',
      '',
      '项目上线时间为2026年6月20日。',
      '',
      '负责人为李四，属于完全不同的公司。',
    ].join('\n'));

    const { batchId } = await coordinator.submitBatch({ filePaths: [a, b], sourceType: KnowledgeAuditSourceType.Manual });
    await coordinator.runBatch(batchId);

    const relations = store.listRelations({ ownerScope: 'user-bug', batchId });
    // 期望：没有任何关系（尤其不该有 supersedes / contradicts）
    expect(
      relations.map((r) => ({ type: r.relationType, reason: r.reason })),
      '内容无关的两个项目不应被判为冲突或版本演进',
    ).toEqual([]);
  });
});
