/**
 * 任务工作区（P1 审查修复轮三）。
 *
 * 存储布局（审查问题 4：版本目录 + 原子切换，中断可检测可恢复）：
 *   <cwd>/.office-requirements/<taskId>/
 *     current.json            ← 提交指针（tmp+rename 原子写，最后更新）
 *     v<N>/{task,blocks,coverage,requirements,conflicts,relations,report}.json
 *     index.json（root 级幂等索引）
 *   写入：staging 目录写全量 → rename 为 v<N> → 原子更新 current.json。
 *   中断：staging 残留或指针未更新 → 加载仍读旧版本；指针失效 → 回退最新完整版本。
 *   旧布局（v2 及以前，文件平铺在任务目录）：加载时识别并迁移到新布局。
 *
 * 迁移（审查问题 1）：schemaVersion 落后时**全量按当前语义重验**所有要求
 * （不是只降级缺字段的项），关系/冲突作废，旧报告删除。
 *
 * 边界（审查问题 5）：taskId 白名单；realpath containment 防穿越/符号链接。
 */
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  DOCX_EVIDENCE_VERSION,
  EvidenceFormat,
  ExtractionStatus,
  REQUIREMENTS_SCHEMA_VERSION,
  REQUIREMENTS_WORKSPACE_DIR,
  RequirementsErrorClass,
  RequirementsTaskStage,
  RequirementsTaskStatus,
  SourceReadStatus,
} from '../../../shared/office/requirements/constants';
import type {
  ConflictGroup,
  PendingRelationConfirmation,
  RelationDecisionRecord,
  Requirement,
  RequirementsTask,
  RequirementsTaskReport,
  SourceBlock,
  SourceCoverage,
  VerificationResult,
  VerifyBinding,
  VersionRelation,
} from '../../../shared/office/requirements/types';
import { mergeRequirements, obsoleteTextConflicts } from './merge';
import { MAX_SYNC_DOCX_BYTES, rebuildDocxEvidence } from './parseAdapter';
import { resolveTaskStatus } from './report';
import { validateProposedRequirement } from './validate';

export interface TaskWorkspaceFiles {
  task: RequirementsTask;
  blocks: SourceBlock[];
  coverage: SourceCoverage[];
  requirements: Requirement[];
  conflicts: ConflictGroup[];
  /** 已核验的版本关系（任务数据，每次提交重新核验） */
  relations: VersionRelation[];
  /** 待用户确认队列（与台账同快照原子提交，P2.0c 一致性） */
  pending: PendingRelationConfirmation[];
  /** 确认决定记录（首决定生效；同决定幂等；反决定拒绝） */
  decided: RelationDecisionRecord[];
  /** 逐项回验结果（P2.0d，与台账同快照） */
  verification: VerificationResult[];
  /** 回验绑定（失效判定输入） */
  verifyBinding?: VerifyBinding;
  report: RequirementsTaskReport | null;
}

/** taskId 白名单：本模块生成的唯一形态，拒绝一切路径穿越输入。 */
export const TASK_ID_PATTERN = /^req-[0-9a-f]{8}$/;

export function assertValidTaskId(taskId: string): void {
  if (!TASK_ID_PATTERN.test(taskId)) {
    throw new Error(`非法 taskId（须匹配 req-xxxxxxxx）: ${JSON.stringify(taskId)}`);
  }
}

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** 单文件原子写：tmp + rename（POSIX 同目录 rename 原子）。 */
function writeJsonAtomic(filePath: string, value: unknown): void {
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeJson(tmp, value);
  fs.renameSync(tmp, filePath);
}

function readJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function workspaceRoot(cwd: string): string {
  if (!path.isAbsolute(cwd)) throw new Error(`cwd 必须是绝对路径: ${JSON.stringify(cwd)}`);
  return path.join(path.resolve(cwd), REQUIREMENTS_WORKSPACE_DIR);
}

function assertContained(root: string, dir: string): void {
  const realRoot = fs.realpathSync(root);
  const realDir = fs.realpathSync(dir);
  if (realDir !== realRoot && !realDir.startsWith(realRoot + path.sep)) {
    throw new Error('任务工作区越界（路径穿越或符号链接逃逸）');
  }
}

interface CurrentPointer {
  storageVersion: number;
}

function versionDir(dir: string, version: number): string {
  return path.join(dir, `v${version}`);
}

function readVersionFiles(vdir: string): TaskWorkspaceFiles | null {
  const manifestPath = path.join(vdir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = readJson<Record<string, string>>(manifestPath);
    const required = ['task.json', 'blocks.json', 'coverage.json', 'requirements.json', 'conflicts.json', 'relations.json'];
    if (!manifest || required.some(name => typeof manifest[name] !== 'string')) return null;
    try {
      for (const [name, digest] of Object.entries(manifest)) {
        if (!/^(task|blocks|coverage|requirements|conflicts|relations|report|pending|decided|verification|verify-binding)\.json$/.test(name)
          || createHash('sha256').update(fs.readFileSync(path.join(vdir, name))).digest('hex') !== digest) return null;
      }
      if (fs.existsSync(path.join(vdir, 'report.json')) !== ('report.json' in manifest)) return null;
    } catch { return null; }
  }
  const task = readJson<RequirementsTask>(path.join(vdir, 'task.json'));
  const blocks = readJson<SourceBlock[]>(path.join(vdir, 'blocks.json'));
  const coverage = readJson<SourceCoverage[]>(path.join(vdir, 'coverage.json'));
  const requirements = readJson<Requirement[]>(path.join(vdir, 'requirements.json'));
  const conflicts = readJson<ConflictGroup[]>(path.join(vdir, 'conflicts.json'));
  const relationsPath = path.join(vdir, 'relations.json');
  // 旧平铺布局可能没有 relations；版本目录必须包含所有必需文件。
  const legacy = !/^v\d+$/.test(path.basename(vdir));
  const relations = !fs.existsSync(relationsPath) && legacy ? [] : readJson<VersionRelation[]>(relationsPath);
  const reportPath = path.join(vdir, 'report.json');
  const report = readJson<RequirementsTaskReport>(reportPath);
  const pendingRaw = readJson<unknown>(path.join(vdir, 'pending.json'));
  const decidedRaw = readJson<unknown>(path.join(vdir, 'decided.json'));
  // 旧布局 pending.json 为 {pending, decided} 合 store；新布局为独立数组文件
  const legacyStore = !Array.isArray(pendingRaw) && pendingRaw && typeof pendingRaw === 'object'
    ? pendingRaw as { pending?: unknown; decided?: unknown } : null;
  const pending = Array.isArray(pendingRaw) ? pendingRaw as PendingRelationConfirmation[]
    : Array.isArray(legacyStore?.pending) ? legacyStore.pending as PendingRelationConfirmation[] : [];
  const decided = Array.isArray(decidedRaw) ? decidedRaw as RelationDecisionRecord[]
    : Array.isArray(legacyStore?.decided) ? legacyStore.decided as RelationDecisionRecord[] : [];
  const verification = readJson<VerificationResult[]>(path.join(vdir, 'verification.json')) ?? [];
  const verifyBinding = readJson<VerifyBinding>(path.join(vdir, 'verify-binding.json')) ?? undefined;
  if (!task || typeof task.taskId !== 'string' || !Number.isInteger(task.schemaVersion)
    || !Number.isInteger(task.ledgerVersion) || !Array.isArray(task.documents) || !Array.isArray(task.errors)
    || !Array.isArray(blocks) || !Array.isArray(coverage) || !Array.isArray(requirements)
    || !Array.isArray(conflicts) || !Array.isArray(relations)
    || !Array.isArray(pending) || !Array.isArray(decided) || !Array.isArray(verification)
    || (fs.existsSync(reportPath) && (!report || report.task?.taskId !== task.taskId
      || report.task?.ledgerVersion !== task.ledgerVersion))) return null;
  const taskDir = legacy ? vdir : path.dirname(vdir);
  if (task.taskId !== path.basename(taskDir) || path.resolve(task.workspacePath) !== path.resolve(taskDir)) return null;
  return { task, blocks, coverage, requirements, conflicts, relations, pending, decided, verification, verifyBinding, report };
}

function validPointer(pointer: CurrentPointer | null): pointer is CurrentPointer {
  return !!pointer && Number.isSafeInteger(pointer.storageVersion) && pointer.storageVersion > 0;
}

/** 列出已提交的版本目录（降序）。 */
function listVersions(dir: string): number[] {
  try {
    return fs.readdirSync(dir)
      .map(name => /^v(\d+)$/.exec(name))
      .filter((m): m is RegExpExecArray => m !== null)
      .map(m => Number(m[1]))
      .sort((a, b) => b - a);
  } catch {
    return [];
  }
}

export function createTask(cwd: string, idempotencyKey?: string): { task: RequirementsTask; reused: boolean } {
  const root = workspaceRoot(cwd);
  fs.mkdirSync(root, { recursive: true });
  const indexPath = path.join(root, 'index.json');
  const index = readJson<Record<string, string>>(indexPath) ?? {};
  if (idempotencyKey && index[idempotencyKey]) {
    const existing = loadTask(cwd, index[idempotencyKey]);
    if (existing) return { task: existing.task, reused: true };
  }
  const taskId = `req-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const now = Date.now();
  const task: RequirementsTask = {
    taskId,
    schemaVersion: REQUIREMENTS_SCHEMA_VERSION,
    docxEvidenceVersion: DOCX_EVIDENCE_VERSION,
    status: RequirementsTaskStatus.Created,
    workspacePath: path.join(root, taskId),
    documents: [],
    createdAt: now,
    updatedAt: now,
    retryCount: 0,
    ledgerVersion: 0,
    errors: [],
  };
  fs.mkdirSync(task.workspacePath, { recursive: true });
  assertContained(root, task.workspacePath);
  if (idempotencyKey) {
    index[idempotencyKey] = taskId;
    writeJsonAtomic(indexPath, index);
  }
  saveTaskFiles({ task, blocks: [], coverage: [], requirements: [], conflicts: [], relations: [], pending: [], decided: [], verification: [], report: null });
  return { task, reused: false };
}

export function loadTask(cwd: string, taskId: string): TaskWorkspaceFiles | null {
  assertValidTaskId(taskId);
  const root = workspaceRoot(cwd);
  const dir = path.join(root, taskId);
  if (!fs.existsSync(dir)) return null;
  assertContained(root, dir);

  let files: TaskWorkspaceFiles | null = null;
  const pointerPath = path.join(dir, 'current.json');
  const pointer = readJson<CurrentPointer>(pointerPath);
  if (validPointer(pointer)) files = readVersionFiles(versionDir(dir, pointer.storageVersion));
  if (!files && (fs.existsSync(pointerPath) || listVersions(dir).length > 0)) {
    // 只恢复有独立提交指针证明的历史版本；孤立 v<N> 可能尚未提交。
    const backup = readJson<CurrentPointer>(path.join(dir, 'previous.json'));
    if (!validPointer(backup)) throw new Error('任务存储指针损坏且无可验证的已提交备份，需人工恢复');
    files = readVersionFiles(versionDir(dir, backup.storageVersion));
    if (!files) throw new Error('任务存储备份不完整，需人工恢复');
    files.task.errors = [...files.task.errors, {
      stage: RequirementsTaskStage.Extract, errorClass: RequirementsErrorClass.WorkspaceIo,
      message: `存储指针或版本损坏，已恢复到已提交的 v${backup.storageVersion}，较新数据可能丢失`, retryable: false,
    }];
    files.task.status = RequirementsTaskStatus.Partial;
    files.report = null;
    writeJsonAtomic(pointerPath, backup);
    saveTaskFiles(files);
  } else if (!files) {
    files = readVersionFiles(dir);
  }
  if (!files) return null;
  return migrateAndRevalidate(files);
}

/** 来源路径边界：绝对路径；词法与真实路径（realpath）均不得位于任何任务工作区内。 */
export function assertSourcePathAllowed(sourcePath: string): string {
  if (!path.isAbsolute(sourcePath)) {
    throw new Error(`来源路径必须是绝对路径: ${JSON.stringify(sourcePath)}`);
  }
  const resolved = path.resolve(sourcePath);
  const assertNotInWorkspace = (p: string): void => {
    if (p.split(path.sep).includes(REQUIREMENTS_WORKSPACE_DIR)) {
      throw new Error(`来源路径不得位于任务工作区内（跨任务访问被拒绝）: ${sourcePath}`);
    }
  };
  assertNotInWorkspace(resolved);
  // 符号链接反例（审查问题 5）：工作区外的链接可能指向其他任务目录，须按真实路径校验
  try {
    assertNotInWorkspace(fs.realpathSync(resolved));
  } catch (error) {
    if (error instanceof Error && error.message.includes('任务工作区内')) throw error;
    // 文件不存在等 IO 错误交给后续读取阶段登记
  }
  return resolved;
}

/** 只使用内容与原快照一致的原件。失败时移除旧块，要求重新提取。 */
function rebuildDocxSources(files: TaskWorkspaceFiles): void {
  for (const source of files.task.documents) {
    if (source.format !== EvidenceFormat.Docx) continue;
    const sourceId = source.id;
    files.blocks = files.blocks.filter(b => b.sourceId !== sourceId);
    files.coverage = files.coverage.filter(c => c.sourceId !== sourceId);
    files.task.errors = files.task.errors.filter(e =>
      e.stage !== RequirementsTaskStage.Extract || e.sourceId !== sourceId);
    try {
      const file = assertSourcePathAllowed(source.path);
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_SYNC_DOCX_BYTES) throw new Error('来源需重新提取');
      const parsed = rebuildDocxEvidence(fs.readFileSync(file), source);
      Object.assign(source, parsed.document);
      files.blocks.push(...parsed.blocks.map(b => ({ ...b, sourceId })));
      files.coverage.push({ ...parsed.coverage, sourceId });
    } catch {
      source.readStatus = SourceReadStatus.Failed;
      source.readFailureReason = '无法按原件哈希重建 DOCX 证据，请重新提取';
      files.coverage.push({ sourceId, blocksTotal: 0, unparsedRegions: [source.readFailureReason] });
    }
    if (source.readFailureReason) files.task.errors.push({
      stage: RequirementsTaskStage.Extract, errorClass: RequirementsErrorClass.SourceUnreadable,
      message: source.readFailureReason, retryable: true, sourceId,
    });
  }
}

/**
 * 迁移全量重验（审查问题 1）：schemaVersion 落后时，所有要求按**当前语义**重新校验
 * （v2 的 confirmed 未经方向/归属/依据关联校验，不可保留）；关系/冲突作废；旧报告删除。
 */
function migrateAndRevalidate(files: TaskWorkspaceFiles): TaskWorkspaceFiles {
  const { task } = files;
  if (task.schemaVersion > REQUIREMENTS_SCHEMA_VERSION || (task.docxEvidenceVersion ?? 0) > DOCX_EVIDENCE_VERSION) {
    throw new Error('台账版本高于当前程序支持的版本，无法安全读取');
  }
  const revalidate = (requirement: Requirement) => {
    const { sourceVerified: _sv, contentChecks: _cc, extractionStatus: _es, verification: _v,
      supersedes: _s, supersededBy: _sb, conflictIds: _ci, ...proposed } = requirement;
    return validateProposedRequirement(proposed, task.documents, files.blocks).requirement;
  };
  const rebuild = task.docxEvidenceVersion !== DOCX_EVIDENCE_VERSION || task.schemaVersion < REQUIREMENTS_SCHEMA_VERSION;
  if (!rebuild && fs.existsSync(path.join(task.workspacePath, 'current.json'))) {
    // 旧版本迁移过的快照可能仍带旧的 SchemaInvalid 迁移提示；补齐独立标记，
    // 否则无关成功提交仍会把它清掉（复核：迁移问题单独保存）。
    let legacyTouched = false;
    if (!task.migrationPendingIds && task.errors.some(e => e.errorClass === RequirementsErrorClass.SchemaInvalid
      && e.message.includes('台账版本过旧'))) {
      // 保守：与首次迁移一致，要求全部旧要求按当前语义重新提交确认。
      task.migrationPendingIds = files.requirements.map(r => r.id);
      task.errors = task.errors.map(e => (e.errorClass === RequirementsErrorClass.SchemaInvalid && e.message.includes('台账版本过旧')
        ? { ...e, errorClass: RequirementsErrorClass.Migration } : e));
      legacyTouched = true;
    }
    // v7 的证据与确认仍有效，只修正派生冲突。剩余冲突、待复核项不能随之转为已确认。
    const obsolete = obsoleteTextConflicts(files.requirements, files.conflicts);
    if (!obsolete.size) {
      if (legacyTouched) {
        task.ledgerVersion += 1;
        files.report = null;
        saveTaskFiles(files);
      }
      return files;
    }
    files.conflicts = files.conflicts.filter(c => !obsolete.has(c.id));
    for (const r of files.requirements) {
      if (!r.conflictIds?.some(id => obsolete.has(id))) continue;
      r.conflictIds = r.conflictIds.filter(id => !obsolete.has(id));
      if (r.conflictIds.length) continue;
      r.conflictIds = undefined;
      if (r.extractionStatus === ExtractionStatus.Conflicted) {
        const checked = revalidate(r);
        r.extractionStatus = checked.extractionStatus;
        r.contentChecks = checked.contentChecks;
        r.sourceVerified = checked.sourceVerified;
      }
    }
    task.status = resolveTaskStatus(task.documents, files.requirements,
      !!(task.errors.length || task.reviewUpdates?.length || files.pending.length));
    task.ledgerVersion += 1;
    // 回验输入未改，保留逐项结果与绑定，读取报告时重新核对绑定并计算交付门。
    files.report = null;
    saveTaskFiles(files);
    return files;
  }
  const fromVersion = task.schemaVersion;
  if (rebuild) rebuildDocxSources(files);
  task.docxEvidenceVersion = DOCX_EVIDENCE_VERSION;
  task.ledgerVersion += 1;
  task.lastCandidateRevision = Math.max(task.lastCandidateRevision ?? 0, ...files.pending.map(p => p.candidateRevision ?? 0));
  task.reviewUpdates = task.reviewUpdates?.map(candidate => {
    const { extractionStatus: _status, ...input } = candidate;
    return { ...validateProposedRequirement(input, task.documents, files.blocks).requirement,
      extractionStatus: ExtractionStatus.NeedsReview };
  });
  const revalidated: Requirement[] = [];
  let downgraded = 0;
  for (const requirement of files.requirements) {
    const checked = revalidate(requirement);
    if (requirement.extractionStatus === ExtractionStatus.Confirmed
      && checked.extractionStatus !== ExtractionStatus.Confirmed) {
      downgraded += 1;
    }
    revalidated.push(checked);
  }
  const merged = mergeRequirements(revalidated);
  files.requirements = merged.requirements;
  task.schemaVersion = REQUIREMENTS_SCHEMA_VERSION;
  task.status = RequirementsTaskStatus.Partial;
  // 迁移提示的清除条件：每条旧要求都按当前语义重新提交确认，或显式全量替换。
  task.migrationPendingIds = revalidated.map(r => r.id);
  task.errors = [
    ...task.errors.filter(e => !e.message.includes('台账版本过旧')),
    {
      stage: RequirementsTaskStage.Validate,
      // 复核：迁移影响（旧 confirmed 降级、旧关系作废）单独保存，不得被无关成功提交清掉。
      errorClass: RequirementsErrorClass.Migration,
      message: `台账版本过旧（v${fromVersion}→v${REQUIREMENTS_SCHEMA_VERSION}），全部要求已按当前语义重验，${downgraded} 条旧 confirmed 降级；旧关系作废，冲突已重算，请重新提交依据`,
      retryable: true,
    },
  ];
  files.report = null;
  files.relations = [];
  files.pending = []; // 旧语义关系作废，待确认候选随之清空（decided 保留作历史）
  files.verification = [];
  files.verifyBinding = undefined;
  files.conflicts = merged.conflicts;
  saveTaskFiles(files);
  return files;
}

export function saveTaskFiles(files: TaskWorkspaceFiles): void {
  assertValidTaskId(files.task.taskId);
  const dir = path.resolve(files.task.workspacePath);
  const root = path.dirname(dir);
  if (path.basename(root) !== REQUIREMENTS_WORKSPACE_DIR) {
    throw new Error('任务工作区路径不符合隔离布局');
  }
  assertContained(root, dir);
  fs.mkdirSync(dir, { recursive: true });
  files.task.updatedAt = Date.now();

  const pointer = readJson<CurrentPointer>(path.join(dir, 'current.json'));
  const nextVersion = Math.max(validPointer(pointer) ? pointer.storageVersion : 0, ...listVersions(dir), 0) + 1;
  const staging = path.join(dir, `.staging-${nextVersion}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  writeJson(path.join(staging, 'blocks.json'), files.blocks);
  writeJson(path.join(staging, 'coverage.json'), files.coverage);
  writeJson(path.join(staging, 'requirements.json'), files.requirements);
  writeJson(path.join(staging, 'conflicts.json'), files.conflicts);
  writeJson(path.join(staging, 'relations.json'), files.relations);
  writeJson(path.join(staging, 'pending.json'), files.pending);
  writeJson(path.join(staging, 'decided.json'), files.decided);
  writeJson(path.join(staging, 'verification.json'), files.verification);
  if (files.verifyBinding) writeJson(path.join(staging, 'verify-binding.json'), files.verifyBinding);
  if (files.report) writeJson(path.join(staging, 'report.json'), files.report);
  writeJson(path.join(staging, 'task.json'), files.task);
  const names = ['task.json', 'blocks.json', 'coverage.json', 'requirements.json', 'conflicts.json', 'relations.json', 'pending.json', 'decided.json', 'verification.json'];
  if (files.verifyBinding) names.push('verify-binding.json');
  if (files.report) names.push('report.json');
  const manifest = Object.fromEntries(names.map(name => [name, createHash('sha256').update(fs.readFileSync(path.join(staging, name))).digest('hex')]));
  writeJson(path.join(staging, 'manifest.json'), manifest);
  // 全量数据就位后原子切换版本目录，再原子更新指针（提交点）
  const target = versionDir(dir, nextVersion);
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(staging, target);
  // 在提交新指针前保留已验证的旧指针；恢复时不可将孤立目录当作已提交。
  if (validPointer(pointer) && readVersionFiles(versionDir(dir, pointer.storageVersion))) {
    writeJsonAtomic(path.join(dir, 'previous.json'), pointer);
  }
  writeJsonAtomic(path.join(dir, 'current.json'), { storageVersion: nextVersion } satisfies CurrentPointer);

  // 清理：保留最近 2 个版本 + 中断残留 staging + 旧布局平铺文件
  // 保留历史版本：孤立目录不代表提交，不能按目录编号清理可信备份。
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.staging-')) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
  if (nextVersion > 1 || pointer) {
    for (const legacy of ['task.json', 'blocks.json', 'coverage.json', 'requirements.json', 'conflicts.json', 'relations.json', 'report.json', 'pending.json', 'decided.json', 'verification.json', 'verify-binding.json']) {
      fs.rmSync(path.join(dir, legacy), { force: true });
    }
  }
}