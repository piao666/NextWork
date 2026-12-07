#!/usr/bin/env node
/**
 * IM 绑定核对脚本（2026-08-10 更新：读 SQLite 真源 + 引擎派生）
 *
 * 真源：`nextclaw.sqlite` 的 `im_config(key='settings')` → `platformAgentBindings`
 *       （UI 写到这里，buildBindings 从这里展开成引擎 bindings）
 * 派生：`openclaw/state/openclaw.json` 的顶层 `bindings`（引擎实际路由用）
 *
 * 用例：
 *   node scripts/check-im-bindings.cjs
 *   node scripts/check-im-bindings.cjs --json
 *   OPENCLAW_STATE_DIR=... node scripts/check-im-bindings.cjs
 *
 * 依赖：Python（用内置 sqlite3 只读读 nextclaw.sqlite，避开 better-sqlite3 的 ABI 跟 Node 版本不匹配）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execSync } = require('node:child_process');

const MULTI_INSTANCE_PLATFORMS = new Set([
  'dingtalk', 'feishu', 'qq', 'wecom', 'nim', 'telegram', 'discord', 'popo',
]);

const APP_BASE = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'NextWorkDev')
  : path.join(os.homedir(), 'AppData', 'Roaming', 'NextWorkDev');

const STATE_DIR = process.env.OPENCLAW_STATE_DIR || path.join(APP_BASE, 'openclaw', 'state');
const ENGINE_CONFIG_PATH = process.env.OPENCLAW_CONFIG_PATH || path.join(STATE_DIR, 'openclaw.json');
const SQLITE_PATH = process.env.IM_SQLITE_PATH || path.join(APP_BASE, 'nextclaw.sqlite');

function loadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`无法读取 ${file}: ${err.message}`);
  }
}

/** 用 Python 内置 sqlite3 只读读 nextclaw.sqlite 的 settings.platformAgentBindings。 */
function readSqliteSettings() {
  if (!fs.existsSync(SQLITE_PATH)) {
    return { error: `SQLite 不存在: ${SQLITE_PATH}`, platformAgentBindings: null, raw_keys: null };
  }
  // 写临时 .py 文件，避免 -c 多行字符串在 shell 里的转义地狱
  const tmpFile = path.join(os.tmpdir(), `check-im-bindings-${process.pid}.py`);
  const script = [
    'import sqlite3, json, os, sys',
    'p = os.environ.get("IM_SQLITE_PATH") or sys.argv[1]',
    'try:',
    '    con = sqlite3.connect("file:" + p + "?mode=ro", uri=True)',
    '    cur = con.cursor()',
    '    row = cur.execute("SELECT value FROM im_config WHERE key = ?", ("settings",)).fetchone()',
    '    con.close()',
    '    if not row:',
    '        print(json.dumps({"platformAgentBindings": None, "raw_keys": None, "error": "no settings row"}))',
    '    else:',
    '        s = json.loads(row[0])',
    '        print(json.dumps({"platformAgentBindings": s.get("platformAgentBindings"), "raw_keys": list(s.keys()), "error": None}))',
    'except Exception as e:',
    '    print(json.dumps({"platformAgentBindings": None, "raw_keys": None, "error": str(e)}))',
    '',
  ].join('\n');
  try {
    fs.writeFileSync(tmpFile, script, 'utf8');
    for (const py of ['python', 'python3', 'py']) {
      try {
        const out = execSync(`${py} ${JSON.stringify(tmpFile)} ${JSON.stringify(SQLITE_PATH)}`, {
          env: { ...process.env, IM_SQLITE_PATH: SQLITE_PATH },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return JSON.parse(out.trim().split('\n').pop());
      } catch {
        // try next interpreter
      }
    }
    return { error: 'Python 不可用（python/python3/py 均失败）', platformAgentBindings: null, raw_keys: null };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
}

function main() {
  const isJson = process.argv.includes('--json');

  const engine = loadJson(ENGINE_CONFIG_PATH);
  const engineBindings = engine.bindings || [];
  const sql = readSqliteSettings();
  const appBindings = sql.platformAgentBindings || {};

  // agent 名映射
  const agentNames = (engine.agents?.list || [])
    .reduce((acc, a) => { acc[a.id] = a.name; return acc; }, {});

  if (isJson) {
    console.log(JSON.stringify({
      sqlitePath: SQLITE_PATH,
      engineConfigPath: ENGINE_CONFIG_PATH,
      appBindings,
      engineBindings,
      sqliteError: sql.error,
    }, null, 2));
    return;
  }

  console.log(`SQLite 真源: ${SQLITE_PATH}`);
  console.log(`引擎派生  : ${ENGINE_CONFIG_PATH}\n`);

  // ========== 1) 真源：imStore settings.platformAgentBindings ==========
  console.log('=== [真源] imStore settings.platformAgentBindings（UI 写入处） ===');
  if (sql.error) {
    console.log(`  读取失败: ${sql.error}`);
  }
  if (Object.keys(appBindings).length === 0) {
    console.log('  (empty —— 没有任何 per-agent 绑定，全部走默认 main agent)');
  }
  const bareKeys = [];
  for (const [key, agentId] of Object.entries(appBindings)) {
    const colonIdx = key.indexOf(':');
    const isBare = colonIdx === -1;
    const platform = isBare ? key : key.slice(0, colonIdx);
    const flag = isBare ? '⚠ BARE(遗留)' : (MULTI_INSTANCE_PLATFORMS.has(platform) ? '[实例]' : '');
    console.log(`  ${key.padEnd(48)} -> ${agentId} (${agentNames[agentId] || '?'})  ${flag}`);
    if (isBare) bareKeys.push({ platform, agentId });
  }

  if (bareKeys.length > 0) {
    console.log('\n  ⚠ 发现遗留 BARE key（多实例渠道不该有裸 key）：');
    for (const { platform, agentId } of bareKeys) {
      console.log(`    ${platform} -> ${agentId} : 会被 buildBindings 展开成 accountId="*" 通道级绑定，`);
      console.log(`      在引擎路由层可能覆盖 per-instance 绑定，并让该 agent 的 IM tab 显示「未选择」。`);
    }
  }

  // ========== 2) 派生：引擎 bindings ==========
  console.log('\n=== [派生] 引擎 bindings（路由用） ===');
  if (engineBindings.length === 0) {
    console.log('  (empty)');
  }
  for (const b of engineBindings) {
    const m = b.match || {};
    const parts = [
      `agent=${b.agentId}`,
      `channel=${m.channel || '?'}`,
      `accountId=${m.accountId || '*'}`,
    ];
    console.log(`  ${parts.join('  ')}`);
  }

  // ========== 3) 渠道 accountId → 实际路由 agent ==========
  console.log('\n=== 渠道 accountId → 引擎路由 agent ===');
  for (const channel of Object.keys(engine.channels || {})) {
    const channelCfg = engine.channels[channel];
    console.log(`  [${channel}]`);
    const accounts = (channelCfg && typeof channelCfg === 'object' && channelCfg.accounts)
      ? Object.entries(channelCfg.accounts)
      : [];
    if (accounts.length === 0) {
      const matched = engineBindings.filter((b) => b.match && b.match.channel === channel);
      if (matched.length === 0) {
        console.log('    无账号、无绑定');
      } else {
        matched.forEach((b) => console.log(`    通道级(accountId=*) -> ${b.agentId}`));
      }
      continue;
    }
    for (const [accountId, accountCfg] of accounts) {
      const name = (accountCfg && accountCfg.name) || accountId;
      const specific = engineBindings.find((b) =>
        b.match && b.match.channel === channel && b.match.accountId === accountId
      );
      const star = engineBindings.find((b) =>
        b.match && b.match.channel === channel && b.match.accountId === '*'
      );
      const routed = specific?.agentId
        || (star ? `${star.agentId} (通道级 *)` : 'main (默认)');
      console.log(`    ${accountId} (${name.padEnd(6)}) -> ${routed}`);
    }
  }
}

main();
