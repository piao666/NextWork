/**
 * 共享契约测试（P1 步骤 1.1 验收）：
 *  - 常量对象值唯一、类型派生一致；
 *  - 类型可表达"未知/冲突/截断"（构造性冒烟）；
 *  - schema 版本与工作区目录常量稳定。
 */
import { describe, expect, test } from 'vitest';

import {
  BlockAnchorKind,
  ConflictResolution,
  ContentCheckStatus,
  ExtractionStatus,
  ParseMethod,
  RequirementCategory,
  RequirementOperator,
  RequirementOrigin,
  REQUIREMENTS_SCHEMA_VERSION,
  REQUIREMENTS_WORKSPACE_DIR,
  RequirementsErrorClass,
  RequirementsTaskStage,
  RequirementsTaskStatus,
  RequirementStrength,
  SourceBlockType,
  SourceDocumentRole,
  SourceReadStatus,
  SubmitMode,
  VerificationMethod,
  VerificationStatus,
} from './constants';
import type {
  ConflictGroup,
  Requirement,
  RequirementsTaskReport,
  SourceCoverage,
  SourceDocument,
} from './types';

const ALL_CONST_OBJECTS = {
  SourceDocumentRole,
  SourceReadStatus,
  SourceBlockType,
  ParseMethod,
  BlockAnchorKind,
  RequirementCategory,
  RequirementOperator,
  RequirementStrength,
  RequirementOrigin,
  ExtractionStatus,
  VerificationStatus,
  VerificationMethod,
  ConflictResolution,
  ContentCheckStatus,
  RequirementsTaskStatus,
  SubmitMode,
  RequirementsTaskStage,
  RequirementsErrorClass,
};

describe('requirements shared constants', () => {
  test('schema version and workspace dir are stable', () => {
    expect(REQUIREMENTS_SCHEMA_VERSION).toBe(5);
    expect(REQUIREMENTS_WORKSPACE_DIR).toBe('.office-requirements');
  });

  test.each(Object.entries(ALL_CONST_OBJECTS))('%s values are unique non-empty strings', (_name, obj) => {
    const values = Object.values(obj);
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) {
      expect(typeof value).toBe('string');
      expect(value.length).toBeGreaterThan(0);
    }
    expect(new Set(values).size).toBe(values.length);
  });

  test('verification statuses cover unknown without folding into passed', () => {
    expect(VerificationStatus.NotChecked).toBe('not_checked');
    expect(VerificationStatus.Uncheckable).toBe('uncheckable');
    expect(VerificationStatus.Passed).toBe('passed');
    expect(Object.values(VerificationStatus)).toHaveLength(6);
  });

  test('task stages follow extract -> validate -> merge -> report', () => {
    expect(Object.values(RequirementsTaskStage)).toEqual(['extract', 'validate', 'merge', 'report']);
  });
});

describe('requirements shared types express unknown/conflict/truncation', () => {
  test('a conflicted mandatory requirement with open conflict group is representable', () => {
    const doc: SourceDocument = {
      id: 'src-1',
      fileName: '招标文件.pdf',
      path: '/tmp/招标文件.pdf',
      contentHash: 'sha256:abc',
      role: SourceDocumentRole.PrimaryRequirements,
      format: 'pdf',
      pageCount: 120,
      readStatus: SourceReadStatus.Partial,
      readFailureReason: 'maxPages 截断',
    };
    const coverage: SourceCoverage = {
      sourceId: doc.id,
      totalPages: 120,
      processedPages: 80,
      failedPages: [{ page: 81, reason: '扫描件无文本层' }],
      truncation: { limit: 80, actual: 120, unit: 'pages' },
      blocksTotal: 640,
      unparsedRegions: ['第 81-120 页'],
    };
    const requirement: Requirement = {
      id: 'REQ-001',
      category: RequirementCategory.Format,
      subject: 'body.font_size',
      operator: RequirementOperator.Equals,
      value: 12,
      unit: 'pt',
      scope: 'technical_response.body',
      strength: RequirementStrength.Mandatory,
      origin: RequirementOrigin.ExplicitText,
      source: { documentId: 'src-1', blockId: 'b-1', quote: '正文使用小四号字体', page: 36 },
      extractionStatus: ExtractionStatus.Conflicted,
      sourceVerified: true,
      contentChecks: [],
      conflictIds: ['CFG-1'],
      verification: { method: VerificationMethod.DocxStyleCheck, status: VerificationStatus.NotChecked },
    };
    const conflict: ConflictGroup = {
      id: 'CFG-1',
      requirementIds: ['REQ-001', 'REQ-002'],
      reason: '补遗与原文字号不一致，无明确修改依据',
      resolution: ConflictResolution.Open,
    };
    expect(coverage.truncation?.actual).toBeGreaterThan(coverage.truncation?.limit ?? 0);
    expect(conflict.resolution).toBe(ConflictResolution.Open);
    expect(requirement.extractionStatus).toBe(ExtractionStatus.Conflicted);
  });

  test('report can carry missing attachment and uncheckable verification', () => {
    const missing: SourceDocument = {
      id: 'src-missing',
      fileName: '附件三.pdf',
      path: '',
      contentHash: '',
      role: SourceDocumentRole.Unknown,
      format: 'pdf',
      readStatus: SourceReadStatus.Failed,
      readFailureReason: '文件缺失',
      referencedButMissing: true,
    };
    const report: RequirementsTaskReport = {
      task: {
        taskId: 'task-1',
        schemaVersion: REQUIREMENTS_SCHEMA_VERSION,
        status: RequirementsTaskStatus.Partial,
        workspacePath: '/tmp/x/.office-requirements/task-1',
        documents: [missing],
        createdAt: 0,
        updatedAt: 0,
        retryCount: 0,
        ledgerVersion: 0,
        errors: [{
          stage: RequirementsTaskStage.Extract,
          errorClass: RequirementsErrorClass.SourceMissing,
          message: '附件三.pdf 缺失',
          retryable: false,
          sourceId: missing.id,
        }],
      },
      coverage: [],
      requirementStats: {
        total: 1,
        byStatus: {
          [ExtractionStatus.Proposed]: 0,
          [ExtractionStatus.Confirmed]: 0,
          [ExtractionStatus.NeedsReview]: 1,
          [ExtractionStatus.Conflicted]: 0,
        },
        byCategory: { [RequirementCategory.Qualification]: 1 },
        mandatoryConfirmed: 0,
      },
      conflicts: [],
      needsReview: [{ sourceId: missing.id, reason: '附件缺失，资质要求无法核验' }],
      verificationSummary: {
        checked: 0, passed: 0, failed: 0, needsReview: 1, uncheckable: 1, notApplicable: 0, notChecked: 0,
      },
      toolLimitations: ['扫描件 OCR 本机不可用'],
    };
    expect(report.task.status).toBe(RequirementsTaskStatus.Partial);
    expect(report.verificationSummary.passed).toBe(0);
    expect(report.task.documents[0].referencedButMissing).toBe(true);
  });
});