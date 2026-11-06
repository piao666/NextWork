#!/usr/bin/env node
// 领卡脚本：按顺序计划取首个未完成任务卡（只读，不写状态）。
// 用法：node "specs/refactors/scheduled-task-consolidation/development/next-task.mjs"
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const base = path.resolve(here, '..'); // specs/refactors/scheduled-task-consolidation
const tasksDir = path.join(base, 'tasks');
const progressFile = path.join(here, 'progress.json');

const plan = JSON.parse(fs.readFileSync(path.join(tasksDir, '单Agent顺序计划.json'), 'utf8'));
const progress = fs.existsSync(progressFile)
  ? JSON.parse(fs.readFileSync(progressFile, 'utf8'))
  : { tasks: {} };

// 加载全部任务卡（除顺序计划自身）
const cards = new Map();
for (const f of fs.readdirSync(tasksDir)) {
  if (!f.endsWith('.json') || f === '单Agent顺序计划.json') continue;
  for (const t of JSON.parse(fs.readFileSync(path.join(tasksDir, f), 'utf8'))) {
    if (cards.has(t.id)) throw new Error('重复任务 id: ' + t.id);
    cards.set(t.id, t);
  }
}

const statusOf = (id) => progress.tasks?.[id]?.status ?? 'not_started';
const DONE = ['done', 'skipped'];

// 依赖检查：任一依赖未完成则该卡不可领
const depsOk = (t) => (t.dependsOn || []).filter((d) => !DONE.includes(statusOf(d)));

let hit = null;
let blockedHit = null;
for (const phase of plan.phases) {
  for (const id of phase.taskIds) {
    const st = statusOf(id);
    if (DONE.includes(st)) continue;
    const card = cards.get(id);
    if (!card) { console.error('任务卡缺失: ' + id); process.exit(1); }
    const missingDeps = depsOk(card);
    const rec = { phase: phase.id, phaseName: phase.name, gate: phase.gate, task: card, status: st };
    if (missingDeps.length > 0) {
      rec.missingDeps = missingDeps; // 依赖未齐：打印并停（不能跳）
      hit = rec; break;
    }
    if (st === 'blocked' || st === 'blocked_external') blockedHit = rec;
    hit = rec; break;
  }
  if (hit) break;
}

if (!hit) {
  const parked = (plan.parked?.taskIds || []).map((id) => ({ id, status: statusOf(id) }));
  console.log(JSON.stringify({ done: true, message: '顺序队列全部完成', parked }, null, 2));
  process.exit(0);
}
if (blockedHit) {
  console.log(JSON.stringify({ ...blockedHit, note: '当前队首为 blocked：先解除（补依赖/拿到产品拍板/修复失败原因），不能跳过。解除方式见 progress.json 中该任务的 blockedReason。' }, null, 2));
  process.exit(0);
}
console.log(JSON.stringify(hit, null, 2));
