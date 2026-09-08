// openclaw-config-8.1-migrate.cjs
// 用途: 把 6.1 遗留下的 openclaw.json 迁移成 v2026.8.1 schema 可接受的格式。
// 每次修改动作都会 console.log 输出, 便于追踪 (只改文件不会改引擎代码)。
// 用法: node scripts/openclaw-config-8.1-migrate.js [--dry-run] [--config PATH]
// 说明: 8.1 schema 只允许已知 key; 6.1 独有的字段必须剥离。
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------- 日志 ----------
const log = (tag, msg) => console.log(`[MIGRATE:${tag}] ${msg}`);

// ---------- 入参 ----------
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const configPath = (() => {
  const i = args.indexOf('--config');
  return i >= 0 ? args[i + 1] : path.join(process.env.APPDATA || '', 'LobsterAI', 'openclaw', 'state', 'openclaw.json');
})();

if (!fs.existsSync(configPath)) {
  console.error('[MIGRATE:FATAL] config not found:', configPath);
  process.exit(1);
}

log('INFO', `config=${configPath}`);
log('INFO', `dryRun=${dryRun}`);

// ---------- 读取 ----------
let raw;
try { raw = fs.readFileSync(configPath, 'utf8'); } catch (e) { console.error('[MIGRATE:FATAL] read failed:', e.message); process.exit(1); }
let cfg;
try { cfg = JSON.parse(raw); } catch (e) { console.error('[MIGRATE:FATAL] invalid JSON:', e.message); process.exit(1); }

// ---------- 备份 ----------
if (!dryRun) {
  const bak = configPath + '.migrate-8.1.bak';
  fs.copyFileSync(configPath, bak);
  log('BACKUP', `created ${bak}`);
}

const removed = [];   // 移除的 6.1 遗留 key
const changed = [];   // 改写/映射的字段

// ---------- 1. models.providers[*].api 6.1 扩展值 → 8.1 合法枚举 ----------
// 8.1 合法: openai-completions | openai-responses | openai-chatgpt-responses |
//           anthropic-messages | google-generative-ai | google-vertex | github-copilot |
//           bedrock-converse-stream | ollama | azure-openai-responses
const LEGACY_APIS = new Set(['lobsterai-model-compat']);
const API_FALLBACK = 'openai-completions';
const providers = cfg.models?.providers;
if (providers && typeof providers === 'object') {
  for (const [pname, pcfg] of Object.entries(providers)) {
    if (pcfg && LEGACY_APIS.has(pcfg.api)) {
      changed.push(`models.providers.${pname}.api: ${pcfg.api} -> ${API_FALLBACK}`);
      if (!dryRun) pcfg.api = API_FALLBACK;
    }
    if (pcfg?.compat && typeof pcfg.compat === 'object' && 'cacheControlFormat' in pcfg.compat) {
      // 8.1 里 cacheControlFormat 属于 compat 联盟成员之一(合法), 保留但记录
      log('KEEP', `models.providers.${pname}.compat.cacheControlFormat (valid in 8.1, kept)`);
    }
  }
}

// ---------- 2. agents.defaults / agents.list[*] 的 cwd ----------
if (cfg.agents) {
  if (cfg.agents.defaults && 'cwd' in cfg.agents.defaults) {
    removed.push('agents.defaults.cwd');
    if (!dryRun) delete cfg.agents.defaults.cwd;
  }
  if (Array.isArray(cfg.agents.list)) {
    for (const [i, agent] of cfg.agents.list.entries()) {
      if (agent && 'cwd' in agent) {
        removed.push(`agents.list[${i}].cwd (id=${agent.id ?? '?'})`);
        if (!dryRun) delete agent.cwd;
      }
    }
  }
}

// ---------- 3. cron.skipMissedJobs ----------
if (cfg.cron && 'skipMissedJobs' in cfg.cron) {
  removed.push('cron.skipMissedJobs');
  if (!dryRun) delete cfg.cron.skipMissedJobs;
}

// ---------- 4. memory: 8.1 保留但逐段记录 ----------
if (cfg.memory) {
  const memStr = JSON.stringify(cfg.memory);
  log('KEEP', `memory section present, size=${memStr.length} bytes`);
}

// ---------- 5. meta.lastTouchedAt ----------
if (cfg.meta && 'lastTouchedAt' in cfg.meta) {
  // 写入时 App 自己会打, 这里不动
  log('KEEP', 'meta.lastTouchedAt present (App rewrites)');
}

// ---------- 输出 ----------
console.log('\n===== MIGRATE RESULT =====');
console.log('REMOVED keys:');
removed.length ? removed.forEach((r) => log('REMOVED', r)) : console.log('  (none)');
console.log('\nCHANGED fields:');
changed.length ? changed.forEach((c) => log('CHANGED', c)) : console.log('  (none)');

if (!dryRun) {
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf8');
  log('WRITE', `config saved (${fs.statSync(configPath).size} bytes)`);
  log('DONE', 'run gateway to verify; if invalid again, look at new error and extend this script');
} else {
  log('DRYRUN', 'would have applied the above; nothing written');
}