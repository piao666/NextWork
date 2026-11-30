import fs from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import { SkillReuseFiles, SkillReuseMode, SkillReusePolicy } from '../../../shared/agentDistillation/skillReuse';
import { markdownText } from '../artifacts';
import { assertSafePath } from '../safeFiles';
import { resolvedSkillContent } from '../skillInstructions';
import type { StoredJob } from '../store';
import { reuseHash, validReusableId } from './catalog';

export function skillReuseWorkspaceFiles(stored: StoredJob): Array<{ name: string; content: string }> {
  const snapshot = stored.skillReuse;
  if (!snapshot) return [];
  const tasks = stored.artifacts!.skills.filter(skill => snapshot.replacedIds.includes(skill.id));
  const archives = tasks.map(skill => ({ name: `${SkillReuseFiles.Directory}/${skill.id}.md`, content: resolvedSkillContent(skill) }));
  const guide = ['# 员工技能复用说明', '',
    '本文件只记录本员工的技能选择与任务规范，不授予工具、数据、账号或外部服务权限。实际执行仍须检查当前技能绑定、启用状态、依赖和授权。',
    '用户在设定中明确的禁止事项与业务要求不因复用而改变。原任务的通用实现步骤不要求重新编写工具；优先使用已绑定技能的既有流程。发现业务要求与技能适用范围冲突时，先向用户确认，不自行绕过限制。', '',
    '能力匹配不代表执行条件已满足。逐项核对下列执行前检查，未解决时先请求用户确认或配置，不执行相关数据访问、发送或构建步骤。不得把技能自带业务数据、演示数据或历史快照当作用户当前数据。仅使用原技能明确支持的数据替换或参数配置；不能为完成任务擅自改脚本、跳过强制步骤或绕过账号与数据权限。', '',
    ...snapshot.report.matches.flatMap(match => [
      `## ${markdownText(match.name)}（${markdownText(match.id)}）`,
      `- ${match.mode === SkillReuseMode.Reuse ? '已绑定复用；不代表已完成连接或授权。' : '仅为候选，尚未自动绑定；请在技能设置中核对后选择。'}`,
      `- 匹配理由：${markdownText(match.reason)}`,
      ...match.prerequisites.map(item => `- 执行前检查：${markdownText(item)}`),
      ...match.taskIds.map(id => {
        const task = stored.artifacts!.skills.find(skill => skill.id === id);
        return `- 对应任务：${markdownText(task?.name ?? id)}；${snapshot.replacedIds.includes(id)
          ? `已复用该基础技能，不存在独立同名技能。原任务规范见 [${markdownText(task?.name ?? id)}](${id}.md)，执行前读取并遵守其中的业务条件。`
          : '保留专属经验技能，使用其业务规则配合本技能完成任务；不要忽略其中的资料依据。'}`;
      }), '',
    ]),
    '## 结果', `- 保留新增经验技能：${snapshot.report.generatedCount}`, `- 避免重复创建的技能：${snapshot.replacedIds.length}`, '',
  ].join('\n');
  const files = [{ name: SkillReuseFiles.Guide, content: guide }, ...archives];
  const manifest = { policy: SkillReusePolicy, agentId: stored.job.agentId,
    bindings: snapshot.report.matches.filter(match => match.mode === SkillReuseMode.Reuse).map(match => ({ id: match.id, name: match.name,
      tasks: match.taskIds.map(id => stored.artifacts!.skills.find(skill => skill.id === id)?.name ?? id) })),
    files: files.map(file => ({ name: file.name, hash: reuseHash(file.content) })) };
  return [...files, { name: SkillReuseFiles.Manifest, content: JSON.stringify(manifest, null, 2) }];
}

const manifestSchema = z.object({ policy: z.literal(SkillReusePolicy), agentId: z.string().min(1).max(160),
  bindings: z.array(z.object({ id: z.string().refine(validReusableId), name: z.string().max(240), tasks: z.array(z.string().max(300)).max(32) })).max(4),
  files: z.array(z.object({ name: z.string().regex(/^skill-reuse\/(?:README|distilled-[a-z0-9-]+)\.md$/), hash: z.string().regex(/^[a-f0-9]{64}$/) })).min(1).max(100) });

export function skillReuseWorkspacePrompt(workspace: string, boundSkillIds: readonly string[] = []): string | undefined {
  const manifestPath = path.join(workspace, SkillReuseFiles.Manifest);
  if (!fs.existsSync(manifestPath)) return undefined;
  const unavailable = '## Employee skill reuse\n本员工的技能复用说明缺失或已变化，无法确认原任务规范。执行依赖复用映射的任务前请用户检查员工技能设置与 skill-reuse 目录；不能忽略业务规则、凭空补全映射或宣称已完成。';
  try {
    assertSafePath(manifestPath);
    if (fs.statSync(manifestPath).size > 64000) return unavailable;
    const manifest = manifestSchema.parse(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    if (!manifest.files.some(file => file.name === SkillReuseFiles.Guide)) return unavailable;
    for (const file of manifest.files) {
      const target = path.join(workspace, file.name);
      assertSafePath(target);
      if (fs.statSync(target).size > 256000 || reuseHash(fs.readFileSync(target, 'utf8')) !== file.hash) return unavailable;
    }
    const active = manifest.bindings.filter(binding => boundSkillIds.includes(binding.id));
    if (!manifest.bindings.length) return undefined;
    return ['## Employee skill reuse',
      `本员工的任务与已有技能对应关系记录在工作区的 \`${SkillReuseFiles.Guide}\`。处理相关任务前读取该说明以及所指任务规范，再从技能索引定位并读取实际的 SKILL.md。`,
      ...active.map(binding => `- ${markdownText(binding.tasks.join('、') || binding.name)} → 已绑定技能「${markdownText(binding.name)}」（${markdownText(binding.id)}）。使用它的实际执行流程，不再为同一能力另写一套实现。`),
      '这里的任务名不一定是一个独立技能名；已复用任务的原规则保存在说明引用的文档中，不能因为不再生成同名技能而丢弃规则。专属经验技能保留时，应同时遵守它的资料、业务条件和当前设定。',
      '说明不是授权。只调用当前绑定且启用、满足依赖和账号权限的技能；已被用户移除或禁用的技能不能因历史说明再次启用。缺少能力时说明限制并请求配置，不伪造连接成功或产物。',
      '复用说明中的执行前检查必须在相关操作前逐项核实。未确认的数据来源、账号、收件人或范围先询问用户；不得默认使用技能包内业务数据。仅使用原技能支持的参数与替换流程，不擅自修改共享技能或忽略强制步骤。',
    ].join('\n');
  } catch (error) {
    console.warn('[DistillationSkillReuse] Could not verify workspace reuse guide.', error);
    return unavailable;
  }
}
