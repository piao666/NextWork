#!/usr/bin/env node
'use strict';

/**
 * NP-PERF —— NEXTWORK / OpenClaw 任务执行链路性能测试（每个节点消耗 → 性能瓶颈）
 *
 * 能力测试（非功能测试）用自动脚本。测两类：
 *   A. 冷启动链路：拉起内置 headless 网关（vendor/openclaw-runtime），量
 *      spawn→ready→ws 握手→hello-ok 各节点耗时；
 *   B. 任务执行链路：对每个测试任务量 submit→ack→首事件→首个可见文本→
 *      每步工具调用→turn 结束 各节点消耗，并记录准确率信号（失败/工具错误）。
 *
 * 用法：
 *   # 自动模式：拉起临时网关跑任务（最接近生产环境；测试完成后自动停掉网关）
 *   node scripts/perf/np-perf.cjs
 *
 *   # 附着模式：连一个已经在跑的 NEXTWORK 网关（比如客户端开着 App 时），
 *   # 直接对线上链路施测
 *   NP_ATTACH=1 NP_GW_URL=ws://127.0.0.1:19877 NP_GW_TOKEN=<token> node scripts/perf/np-perf.cjs
 *
 * 环境变量：
 *   NP_ATTACH=1                           连已运行网关（不自己启动）
 *   NP_GW_URL=ws://127.0.0.1:19877        （自动模式默认 19877；附着模式必填）
 *   NP_GW_TOKEN=xxx                       （自动模式默认 headless-test-token）
 *   NP_RUNTIME=/path/to/runtime           openclaw-runtime 目录（默认 vendor/openclaw-runtime/win-x64）
 *   NP_TASKS=/path/to/tasks.json          用例集（默认本目录 np-tasks.json；也支持 .cjs）
 *   NP_REPEAT=1                           每个用例重复次数
 *   NP_TIMEOUT_MS=180000                  单用例最长等待
 *   NP_OUT=./reports                      报告输出目录（默认 scripts/perf/reports）
 *   NP_VERBOSE=1                          打印每个原始帧（调试协议用）
 *   NP_SELFTEST=1                         不连网关，起一个 mock WS 服务器自测协议
 *   NP_NO_LAUNCH_SHUTDOWN=1               自动模式下测试完毕不杀网关（排障用）
 *   NP_EXTRA_ENV='{"KEY":"VAL"}'          透传给 headless 网关进程的额外环境变量（provider 密钥等）
 *   NP_KEEP_STATE=1                       跑完保留临时 state 目录（日志里会打印路径）
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');

let WebSocket;
try {
  // eslint-disable-next-line global-require
  WebSocket = require('ws');
} catch {
  WebSocket = globalThis.WebSocket; // Node >= 22 内置 WebSocket
}

// ---------------------------------------------------------------- 配置
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const IS_WIN = process.platform === 'win32';

function envBool(name, def = false) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  return !/^(0|false|no|off)$/i.test(v);
}

const CFG = {
  attach: envBool('NP_ATTACH'),
  verbose: envBool('NP_VERBOSE'),
  selftest: envBool('NP_SELFTEST'),
  keepGateway: envBool('NP_NO_LAUNCH_SHUTDOWN'),
  gwUrl: process.env.NP_GW_URL || '',
  gwToken: process.env.NP_GW_TOKEN || 'headless-test-token',
  extraEnv: (() => {
    try {
      return process.env.NP_EXTRA_ENV ? JSON.parse(process.env.NP_EXTRA_ENV) : {};
    } catch {
      return {};
    }
  })(),
  keepState: envBool('NP_KEEP_STATE'),
  runtimeDir: process.env.NP_RUNTIME || path.join(PROJECT_ROOT, 'vendor', 'openclaw-runtime', 'win-x64'),
  tasksPath: process.env.NP_TASKS || path.join(__dirname, 'np-tasks.json'),
  repeat: Math.max(1, Number(process.env.NP_REPEAT || '1') || 1),
  timeoutMs: Math.max(10000, Number(process.env.NP_TIMEOUT_MS || '180000') || 180000),
  outDir: process.env.NP_OUT || path.join(__dirname, 'reports'),
};

// ---------------------------------------------------------------- utils
function stamp() {
  return new Date().toISOString();
}
function log(...args) {
  console.log(`[${stamp()}][np-perf]`, ...args);
}
function warn(...args) {
  console.warn(`[${stamp()}][np-perf][warn]`, ...args);
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}
async function isPortInUse(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(true));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(false));
    });
  });
}
function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}
function summarize(name, samples) {
  const vals = samples.map((s) => (typeof s === 'object' ? s.ms : s)).filter((n) => Number.isFinite(n));
  const sorted = [...vals].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return { name, n: 0, values: [] };
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    name,
    n,
    mean: Math.round(sum / n),
    p50: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted[n - 1],
    min: sorted[0],
    values: sorted,
  };
}

// ---------------------------------------------------------------- WS RPC client
const MIN_PROTOCOL = 4;
const MAX_PROTOCOL = 4;

class GwClient {
  constructor(url, token, opts = {}) {
    this.url = url;
    this.token = token;
    this.opts = opts;
    this.pending = new Map();
    this.seq = 0;
    this.ws = null;
    this.connectNonce = null;
    this.connectSent = false;
    this.onEvent = opts.onEvent || (() => {}); // (frame) => void, frame={event,payload,seq}
    this.hello = null;
  }

  connect(timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url, { handshakeTimeout: 10000 });
      this.ws = ws;
      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* noop */ }
        reject(new Error(`connect handshake timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      ws.on('open', () => {
        if (CFG.verbose) log('ws open, waiting connect.challenge...');
      });
      ws.on('message', (raw) => {
        let frame;
        try {
          frame = JSON.parse(raw.toString());
        } catch (e) {
          warn('non-JSON frame:', raw.toString().slice(0, 200));
          return;
        }
        if (CFG.verbose) log('IN ', JSON.stringify(redactFrame(frame)).slice(0, 1200));
        this.handleFrame(frame);
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      ws.on('close', (code, reasonBuf) => {
        clearTimeout(timer);
        const reason = Buffer.isBuffer(reasonBuf) ? reasonBuf.toString() : String(reasonBuf || '');
        if (!this.hello) reject(new Error(`closed before hello-ok: code=${code} reason=${reason}`));
        for (const [, p] of this.pending) p.reject(new Error(`gateway closed: code=${code} reason=${reason}`));
        this.pending.clear();
      });

      // resolve on hello-ok
      this._resolveHello = (hello) => {
        clearTimeout(timer);
        this.hello = hello;
        resolve(hello);
      };
    });
  }

  request(method, params, opts = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('gateway not connected'));
    }
    const id = crypto.randomUUID();
    const frame = { type: 'req', id, method, params };
    const promise = new Promise((resolve, reject) => {
      const timeoutMs = opts.timeoutMs ?? 60000;
      const timer = timeoutMs
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`request timeout for ${method} after ${timeoutMs}ms`));
          }, timeoutMs)
        : null;
      this.pending.set(id, {
        resolve,
        reject,
        cancel: () => timer && clearTimeout(timer),
      });
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        const out = JSON.stringify(frame);
        if (CFG.verbose) log('OUT ', out.slice(0, 2000));
        this.ws.send(out);
      } else {
        clearTimeout(timer);
        reject(new Error('gateway not connected (send)'));
      }
    });
    return promise;
  }

  handleFrame(frame) {
    if (frame.type === 'event') {
      if (frame.event === 'connect.challenge') {
        this.connectNonce = String(frame.payload?.nonce || '').trim();
        if (!this.connectNonce) {
          warn('connect.challenge without nonce');
        }
        if (!this.connectSent && this.connectNonce) {
          this.connectSent = true;
          this.request('connect', this.buildConnectParams(this.connectNonce))
            .then((hello) => this._resolveHello && this._resolveHello(hello))
            .catch((err) => warn('connect failed:', err.message));
        }
        return;
      }
      this.seq = Math.max(this.seq, Number(frame.seq) || 0);
      this.onEvent(frame);
      return;
    }
    if (frame.type === 'res') {
      const p = this.pending.get(frame.id);
      if (p) {
        this.pending.delete(frame.id);
        p.cancel && p.cancel();
        if (frame.ok) p.resolve(frame.payload);
        else p.reject(Object.assign(new Error(`${frame.error?.code || 'RPC_ERROR'}: ${frame.error?.message || 'unknown'}`), { error: frame.error }));
      }
      return;
    }
    warn('unknown frame type:', frame.type);
  }

  buildConnectParams(nonce) {
    return {
      minProtocol: MIN_PROTOCOL,
      maxProtocol: MAX_PROTOCOL,
      client: {
        id: 'gateway-client',
        displayName: 'NextWork-Perf',
        version: '0.0.0-perf',
        platform: process.platform,
        mode: 'backend',
        instanceId: 'np-perf',
      },
      caps: ['tool-events'],
      role: 'operator',
      scopes: ['operator.admin'],
      auth: { token: this.token },
    };
  }

  close() {
    if (this.ws) {
      try { this.ws.close(); } catch { /* noop */ }
    }
  }
}

function redactFrame(frame) {
  if (frame && frame.type === 'req' && frame.method === 'connect' && frame.params && frame.params.auth) {
    return { ...frame, params: { ...frame.params, auth: { ...frame.params.auth, token: frame.params.auth.token ? '[redacted]' : undefined } } };
  }
  return frame;
}

// ---------------------------------------------------------------- headless 网关拉起
function resolveRuntimePath() {
  const entry = path.join(CFG.runtimeDir, 'gateway-launcher.cjs');
  const electronExe = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const missing = [];
  if (!fs.existsSync(entry)) missing.push(`gateway-launcher.cjs（runtime 目录：${CFG.runtimeDir}）`);
  if (!fs.existsSync(electronExe)) missing.push('electron.exe（node_modules/electron）');
  if (missing.length) {
    const hint = fs.existsSync(path.join(PROJECT_ROOT, 'vendor', 'openclaw-runtime'))
      ? `当前 vendor/openclaw-runtime 下没有 win-x64 产物，请先执行：\n    bash scripts/build-openclaw-runtime.sh win-x64`
      : '';
    throw new Error(`找不到内置网关运行环境：${missing.join('、')}。${hint}`);
  }
  return { entry, electronExe };
}

function prepareTempState() {
  // 用独立临时 state，避免动用户真实的 NextWorkDev/openclaw 配置。
  // 布局与真实环境一致：OPENCLAW_HOME=base，OPENCLAW_STATE_DIR=base/state，config 在 state/ 下。
  const realBase = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LobsterAI', 'openclaw');
  const realState = path.join(realBase, 'state');
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'np-perf-'));
  const tmpState = path.join(tmpBase, 'state');
  fs.mkdirSync(path.join(tmpState, 'logs'), { recursive: true });
  const cfgCandidates = [path.join(realState, 'openclaw.json'), path.join(realBase, 'openclaw.json')];
  for (const cfg of cfgCandidates) {
    if (fs.existsSync(cfg)) {
      fs.copyFileSync(cfg, path.join(tmpState, 'openclaw.json'));
      break;
    }
  }
  // gateway-token 可选（我们通过 --token 传入），但复制过来保险
  try {
    fs.copyFileSync(path.join(realState, 'gateway-token'), path.join(tmpState, 'gateway-token'));
  } catch { /* optional */ }
  return { tmpBase, tmpState, realState };
}

function launchGateway(port, token) {
  const { entry, electronExe } = resolveRuntimePath();
  const { tmpBase, tmpState } = prepareTempState();
  const env = {
    ...process.env,
    ...CFG.extraEnv,
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ASAR: '1',
    OPENCLAW_HOME: tmpBase,
    OPENCLAW_STATE_DIR: tmpState,
    OPENCLAW_SKIP_CHANNELS: '1',
    OPENCLAW_LOG_LEVEL: CFG.verbose ? 'debug' : 'info',
    NODE_OPTIONS: '',
    TZ: 'Asia/Shanghai',
    OPENCLAW_GATEWAY_TOKEN: token,
    // 与 scripts/headless-gateway.cjs 一致：headless 场景用占位值满足 secret ref 解析
    LOBSTER_PROXY_TOKEN: 'headless-proxy-token',
    LOBSTER_MCP_BRIDGE_SECRET: 'headless-mcp-secret',
  };
  delete env.OPENCLAW_CONFIG_PATH;

  const args = [entry, 'gateway', '--bind', 'loopback', '--port', String(port), '--token', token, '--verbose', '--allow-unconfigured'];

  const launchedAt = Date.now();
  const child = spawn(electronExe, args, { cwd: CFG.runtimeDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdoutBuf = '';
  let stderrBuf = '';
  child.stdout.on('data', (d) => { stdoutBuf += d.toString(); });
  child.stderr.on('data', (d) => { stderrBuf += d.toString(); });
  child.on('exit', (code, signal) => {
    log(`headless 网关子进程退出 code=${code} signal=${signal}`);
  });

  return {
    child,
    host: `ws://127.0.0.1:${port}`,
    token,
    launchedAt,
    stateDir: tmpState,
    isReady() {
      return /\[gateway\] ready|http server listening|listening on/i.test(stdoutBuf) || /ready/i.test(stderrBuf);
    },
    snapshotStdout() { return stdoutBuf; },
    snapshotStderr() { return stderrBuf; },
    async shutdown() {
      try { child.kill('SIGKILL'); } catch { /* noop */ }
      await sleep(300);
    },
  };
}

// ---------------------------------------------------------------- 单个任务执行
async function runTask(client, task, ctx) {
  const runId = `np-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const sessionKey = `agent:${task.agentId || 'main'}:np-perf:${task.id || 'task'}.${Date.now()}`;
  const trace = {
    taskId: task.id,
    name: task.name,
    level: task.level || 'L1',
    runId,
    sessionKey,
    startedAt: Date.now(),
    events: [], // {ms, sts?, kind, detail}
    nodes: {},
    _firstTextPushed: false, // 内部去重标志
    accuracy: { failed: false, failReason: '', toolErrors: [], toolSteps: 0, textLength: 0 },
  };
  const push = (kind, detail = '', extra = {}) => {
    trace.events.push({ ms: Date.now(), ...(extra.sts ? { sts: extra.sts } : {}), kind, detail });
  };

  let settled = false;
  // chat.send 返回的 runId 可能与预生成的不同，事件匹配接受两者
  const acceptedRunIds = new Set([runId]);
  const terminal = (kind, detail) => {
    if (settled) return;
    settled = true;
    push(kind, detail);
  };

  // 事件监听
  const handleClientEvent = (frame) => {
    const evt = frame.event;
    const payload = frame.payload || {};
    const runMatch = payload && typeof payload.runId === 'string' && acceptedRunIds.has(payload.runId);
    if (!runMatch) return; // 其他 run 的事件忽略

    if (evt === 'sessions.changed' || evt === 'exec.approval.requested' || evt === 'exec.approval.resolved') {
      if (CFG.verbose) push('evt:' + evt, safeStr(payload).slice(0, 300));
      return;
    }

    if (evt === 'agent') {
      const data = payload.data || {};
      const sts = Number(payload.ts) || 0;
      if (!runMatch) return; // 其他 run 的事件忽略（已在外层过滤，保险保留）

      const phase = typeof data.phase === 'string' ? data.phase : '';
      const hasToolCallId = Object.prototype.hasOwnProperty.call(data, 'toolCallId');
      const lifecyclePhases = ['start', 'end', 'error', 'fallback'];
      const toolPhases = ['start', 'update', 'result', 'end'];

      // 生命周期事件：agent 级 start/end/error（无 toolCallId 且 phase 命中生命周期）
      const isLifecycle = !hasToolCallId && lifecyclePhases.includes(phase);
      if (isLifecycle) {
        if (phase === 'start') push('agent:lifecycleStart', '', { sts });
        if (phase === 'end') { push('agent:lifecycleEnd', '', { sts }); terminal('turn:end', 'lifecycle-end'); }
        if (phase === 'error') {
          push('agent:lifecycleError', '', { sts });
          trace.accuracy.failed = true;
          trace.accuracy.failReason = `agent lifecycle error: ${safeStr(data.error || data.message || data.detail).slice(0, 300)}`;
          terminal('turn:end', 'lifecycle-error');
        }
        return;
      }
      // tool 事件（有 toolCallId）
      if (hasToolCallId && toolPhases.includes(phase)) {
        const toolCallId = String(data.toolCallId || '');
        const toolName = String(data.name || 'Tool');
        if (phase === 'start') {
          trace.accuracy.toolSteps += 1;
          trace.events.push({ ms: Date.now(), sts: sts || undefined, kind: `tool:start`, detail: toolName, toolCallId });
        } else if (phase === 'result' || phase === 'end') {
          trace.events.push({ ms: Date.now(), sts: sts || undefined, kind: `tool:result`, detail: toolName, toolCallId });
          if (isToolError(data)) {
            trace.accuracy.toolErrors.push({ toolName, toolCallId, hint: safeStr(data.error || data.result).slice(0, 200) });
          }
        }
        return;
      }
      // 助手文本流（stream=assistant 的增量事件）
      if (payload.stream === 'assistant' && !trace._firstTextPushed) {
        trace._firstTextPushed = true;
        push('agent:assistantText', (data.content || data.text || '').slice(0, 60), { sts });
      }
      return;
    }

    if (evt === 'chat') {
      const p = payload || {};
      const m = p.message || p;
      if (m && typeof m === 'object' && m.role === 'assistant') {
        const content = typeof m.content === 'string' ? m.content : (m.content && Array.isArray(m.content) ? JSON.stringify(m.content).slice(0, 120) : '');
        if (content.trim()) {
          trace.accuracy.textLength = Math.max(trace.accuracy.textLength, content.length);
        }
        if (!trace._firstTextPushed) {
          trace._firstTextPushed = true;
          push('chat:assistant', content.slice(0, 60), {});
        }
      }
      return;
    }
  };

  // 订阅（client.onEvent 只能有一个 handler，这里用包一层收集所有 run）
  ctx.onGatewayEvent = (frame) => {
    handleClientEvent(frame);
    ctx._allEvents = ctx._allEvents || [];
    ctx._allEvents.push({ ms: Date.now(), frameType: 'event', event: frame.event, payload: safeStr(frame.payload).slice(0, 600) });
  };

  try {
    push('run:submit');
    const res = await client.request('chat.send', {
      sessionKey,
      message: task.message,
      deliver: false,
      idempotencyKey: runId,
      ...(Array.isArray(task.skillFilter) ? { skillFilter: task.skillFilter } : {}),
      timeoutMs: CFG.timeoutMs,
    }, { timeoutMs: Math.min(CFG.timeoutMs, 90000) });

    const resJson = safeStr(res);
    push('run:ack', resJson.slice(0, 200));

    // 事件中的 runId 可能与预生成不同，绑定官方 runId
    if (res && typeof res.runId === 'string' && res.runId) {
      acceptedRunIds.add(res.runId);
    }

    // 等 turn 结束
    const deadline = Date.now() + CFG.timeoutMs;
    while (!settled) {
      if (Date.now() > deadline) {
        trace.accuracy.failed = true;
        trace.accuracy.failReason = `timeout after ${CFG.timeoutMs}ms`;
        terminal('turn:end', 'timeout');
        break;
      }
      await sleep(50);
    }
  } catch (err) {
    trace.accuracy.failed = true;
    trace.accuracy.failReason = `${err.message}`;
    terminal('run:error', err.message);
  }

  trace.endedAt = Date.now();
  trace.nodes = computeNodes(trace);
  return trace;
}

function isToolError(data) {
  if (data.isError === true) return true;
  if (data.error) return true;
  if (data.result && typeof data.result === 'object' && data.result.isError === true) return true;
  if (typeof data.result === 'string' && /^(?:error|failed|exception)/i.test(data.result.trim())) return true;
  return false;
}

function safeStr(v) {
  try {
    if (v === undefined) return '';
    if (typeof v === 'string') return v;
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

// 根据 event 列表计算各节点耗时
function computeNodes(trace) {
  const nodes = {};
  const evs = trace.events;
  const findFirst = (kinds) => evs.find((e) => kinds.includes(e.kind));
  const findLast = (kinds) => [...evs].reverse().find((e) => kinds.includes(e.kind));

  const t0 = trace.startedAt;
  const submitEv = findFirst(['run:submit']);
  const ackEv = findFirst(['run:ack']);
  const firstEventEv = evs.find((e) => e.kind.startsWith('agent:') || e.kind.startsWith('chat:') || e.kind.startsWith('tool:'));
  const lifecycleStart = findFirst(['agent:lifecycleStart']);
  const firstText = findFirst(['agent:assistantText']) || findFirst(['chat:assistant']);
  const turnEnd = findLast(['turn:end', 'run:error']);
  const toolStarts = evs.filter((e) => e.kind === 'tool:start');
  const toolResults = evs.filter((e) => e.kind === 'tool:result');

  const total = turnEnd ? turnEnd.ms - t0 : trace.endedAt - t0;
  nodes.total = total;

  if (ackEv && submitEv) {
    nodes.ack = ackEv.ms - submitEv.ms; // chat.send 往返（含网关受理）
  }
  if (firstEventEv) {
    nodes.firstEvent = firstEventEv.ms - (ackEv?.ms || t0); // ack→首个事件
  }
  if (lifecycleStart) {
    nodes.lifecycleStart = lifecycleStart.ms - (ackEv?.ms || t0); // ack→agent 生命周期开始
  }
  if (firstText) {
    nodes.firstText = firstText.ms - (ackEv?.ms || t0); // TTFB：ack→首个可见文本
    nodes.firstTextFromStart = firstText.ms - t0;
  }
  if (turnEnd) {
    nodes.turnDuration = turnEnd.ms - t0;
    if (ackEv) nodes.ackToEnd = turnEnd.ms - ackEv.ms;
  }

  // 工具步骤
  const byTool = {};
  const done = new Map();
  for (const s of toolStarts) done.set(s.toolCallId, s.ms);
  for (const r of toolResults) {
    const tCallId = r.toolCallId;
    const startMs = done.get(tCallId);
    if (startMs !== undefined) {
      const dur = r.ms - startMs;
      (byTool[r.detail] = byTool[r.detail] || []).push(dur);
    }
  }
  nodes.tools = Object.entries(byTool).map(([name, durations]) => ({ name, n: durations.length, max: Math.max(...durations), mean: Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) })).sort((a, b) => b.max - a.max);

  // 模型思考间隔：工具 result → 下一个 tool start（一段"回想时间"）
  let modelThinkMs = 0;
  for (let i = 0; i < toolResults.length; i += 1) {
    const nextStart = toolStarts.find((s) => s.ms > toolResults[i].ms);
    if (nextStart) modelThinkMs += nextStart.ms - toolResults[i].ms;
  }
  nodes.modelThinkMs = modelThinkMs;

  return nodes;
}

// ---------------------------------------------------------------- 统计与报告
async function writeReport(runs, ctx) {
  fs.mkdirSync(CFG.outDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const jsonPath = path.join(CFG.outDir, `np-perf-${ts}.json`);
  const mdPath = path.join(CFG.outDir, `np-perf-${ts}.md`);

  const report = {
    generatedAt: stamp(),
    cfg: {
      attach: CFG.attach,
      gwUrl: ctx.host,
      repeat: CFG.repeat,
      timeoutMs: CFG.timeoutMs,
      gwStartedMs: ctx.gwStartedMs || null,
      gwHelloMs: ctx.gwHelloMs || null,
    },
    runs,
    stats: {},
  };

  // 每节点统计
  const byNode = {};
  for (const r of runs) {
    for (const [k, v] of Object.entries(r.nodes)) {
      if (!['tools', 'modelThinkMs'].includes(k)) {
        (byNode[k] = byNode[k] || []).push({ ms: v, runId: r.runId, taskId: r.taskId });
      }
    }
    if (r.nodes.tools) {
      for (const t of r.nodes.tools) {
        const key = `tool:${t.name}`;
        for (const d of t.values || []) (byNode[key] = byNode[key] || []).push({ ms: d, runId: r.runId, taskId: r.taskId });
      }
      if (r.nodes.modelThinkMs > 0) {
        (byNode['tool:roundtrip'] = byNode['tool:roundtrip'] || []).push({ ms: r.nodes.modelThinkMs, runId: r.runId, taskId: r.taskId });
      }
    }
  }
  const nodeOrder = ['total', 'turnDuration', 'ack', 'firstEvent', 'lifecycleStart', 'firstText', 'firstTextFromStart', 'ackToEnd'];
  report.stats = Object.fromEntries(Object.entries(byNode).map(([k, samples]) => [k, summarize(k, samples)]));

  const failedRuns = runs.filter((r) => r.accuracy.failed);
  const toolErrorRuns = runs.filter((r) => r.accuracy.toolErrors.length > 0);

  const lines = [];
  lines.push(`# NEXTWORK 任务执行链路性能报告`);
  lines.push('');
  lines.push(`- 生成时间：${stamp()}`);
  lines.push(`- 连接方式：${CFG.attach ? '附着已运行网关（生产链路）' : '自动拉起 headless 网关'}`);
  lines.push(`- 网关地址：${ctx.host}`);
  lines.push(`- 用例：${runs.length} 个（repeat=${CFG.repeat}）`);
  if (ctx.gwStartedMs) lines.push(`- 网关冷启动（spawn→ready→hello）：${ctx.gwStartedMs}ms / hello ${ctx.gwHelloMs}ms`);
  lines.push('');
  lines.push(`## 一、节点耗时统计（ms，越慢越接近瓶颈）`);
  lines.push('');
  lines.push(`| 节点 | 含义 | n | min | p50 | p90 | p95 | p99 | max | mean |`);
  lines.push(`| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
  const nodeMeaning = {
    total: '单个用例总耗时',
    turnDuration: 'turn 持续时间（submit→结束）',
    ack: 'chat.send 往返（提交→网关受理返回）',
    firstEvent: 'acl→首个网关事件',
    lifecycleStart: 'ack→agent 生命周期 start',
    firstText: 'TTFB ack→首个可见文本',
    firstTextFromStart: 'TTFB submit→首个可见文本',
    ackToEnd: 'ack→turn 结束',
  };
  for (const k of nodeOrder) {
    const s = report.stats[k];
    if (!s || !s.n) continue;
    lines.push(`| ${k} | ${nodeMeaning[k] || k} | ${s.n} | ${s.min} | ${s.p50} | ${s.p90} | ${s.p95} | ${s.p99} | ${s.max} | ${s.mean} |`);
  }
  for (const [k, s] of Object.entries(report.stats)) {
    if (nodeOrder.includes(k)) continue;
    lines.push(`| ${k} | ` + (nodeMeaning[k] || k) + ` | ${s.n} | ${s.min} | ${s.p50} | ${s.p90} | ${s.p95} | ${s.p99} | ${s.max} | ${s.mean} |`);
  }
  lines.push('');
  lines.push(`## 二、准确率 / 健壮性`);
  lines.push('');
  lines.push(`- 用例数：${runs.length}，失败：${failedRuns.length}，工具调用出错用例：${toolErrorRuns.length}`);
  for (const r of failedRuns) {
    lines.push(`  - ❌ ${r.taskId} ${r.name}：${r.accuracy.failReason}`);
  }
  for (const r of toolErrorRuns) {
    for (const te of r.accuracy.toolErrors) {
      lines.push(`  - ⚠️ ${r.taskId} ${r.name} 工具 ${te.toolName} 出错：${te.hint}`);
    }
  }
  if (!failedRuns.length && !toolErrorRuns.length) lines.push('  - ✅ 全部用例通过，无工具级错误');
  lines.push('');
  lines.push(`## 三、每个用例瀑布图`);
  lines.push('');
  for (const r of runs) {
    const n = r.nodes;
    lines.push(`### ${r.taskId} ${r.name}（总 ${n.total}ms${r.accuracy.failed ? '，❌失败' : ''}）`);
    lines.push('');
    if (n.ack !== undefined) lines.push(`- 提交→ack：${n.ack}ms`);
    if (n.lifecycleStart !== undefined) lines.push(`- ack→生命周期start：${n.lifecycleStart}ms`);
    if (n.firstEvent !== undefined) lines.push(`- ack→首事件：${n.firstEvent}ms`);
    if (n.firstText !== undefined) lines.push(`- ack→首文本(TTFB)：${n.firstText}ms`);
    if (n.ackToEnd !== undefined) lines.push(`- ack→结束：${n.ackToEnd}ms`);
    if (n.tools && n.tools.length) {
      lines.push(`- 工具步骤（${r.accuracy.toolSteps} 次）：`);
      for (const t of n.tools) lines.push(`  - ${t.name}：${t.n} 次，max ${t.max}ms / avg ${t.mean}ms`);
      if (n.modelThinkMs) lines.push(`  - 模型回想间隔累计：${n.modelThinkMs}ms`);
    }
    lines.push('');
  }
  if (ctx._allEvents && CFG.verbose) {
    fs.writeFileSync(path.join(CFG.outDir, `np-perf-events-${ts}.jsonl`), ctx._allEvents.map((e) => JSON.stringify(e)).join('\n'));
  }

  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(mdPath, lines.join('\n'));
  return { jsonPath, mdPath };
}

// ---------------------------------------------------------------- 自测（mock 网关）
async function selftest() {
  log('NP_SELFTEST=1，启动 mock 网关自测协议...');
  const { WebSocketServer } = require('ws');
  const port = await pickFreePort();
  const wss = new WebSocketServer({ host: '127.0.0.1', port });
  wss.on('connection', (ws) => {
    // 与真实网关一致：连接后先发 connect.challenge
    ws.send(JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'mock-nonce', ts: Date.now() } }));
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'req' && frame.method === 'connect') {
        ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: true, payload: { type: 'hello-ok', protocol: 4, server: { version: 'mock', connId: 'x' }, features: { methods: ['chat.send'], events: [] }, auth: { role: 'operator', scopes: ['operator.admin'] }, policy: {} } }));
      } else if (frame.type === 'req' && frame.method === 'chat.send') {
        ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: true, payload: { runId: 'mock-run' } }));
        // 回放一段典型事件流：lifecycle start → assistant 文本 → tool start → tool result → lifecycle end
        const t0 = Date.now();
        setTimeout(() => ws.send(JSON.stringify({ type: 'event', event: 'agent', payload: { runId: 'mock-run', seq: 1, stream: 'assistant', ts: t0, data: { phase: 'start', sessionKey: frame.params.sessionKey } } })), 120);
        setTimeout(() => ws.send(JSON.stringify({ type: 'event', event: 'agent', payload: { runId: 'mock-run', seq: 2, stream: 'assistant', ts: t0 + 500, data: { content: '好的，我来处理', role: 'assistant' } } })), 500);
        setTimeout(() => ws.send(JSON.stringify({ type: 'event', event: 'agent', payload: { runId: 'mock-run', seq: 3, stream: 'tools', ts: t0 + 650, data: { phase: 'start', toolCallId: 'tc1', name: 'read' } } })), 650);
        setTimeout(() => ws.send(JSON.stringify({ type: 'event', event: 'agent', payload: { runId: 'mock-run', seq: 4, stream: 'tools', ts: t0 + 900, data: { phase: 'result', toolCallId: 'tc1', name: 'read' } } })), 900);
        setTimeout(() => ws.send(JSON.stringify({ type: 'event', event: 'agent', payload: { runId: 'mock-run', seq: 5, stream: 'assistant', ts: t0 + 1000, data: { phase: 'end', sessionKey: frame.params.sessionKey } } })), 1000);
      }
    });
  });

  const ctx = { host: `ws://127.0.0.1:${port}`, onGatewayEvent: () => {} };
  const client = new GwClient(`ws://127.0.0.1:${port}`, 'mock-token', { onEvent: (f) => ctx.onGatewayEvent && ctx.onGatewayEvent(f) });
  await client.connect(5000);
  log('hello-ok 成功。');
  const trace = await runTask(client, { id: 'self-1', name: '自测', level: 'L1', message: '自测' }, ctx);
  log('自测 trace:', JSON.stringify(trace.nodes));
  log('自测事件数:', trace.events.length, ' accuracy:', JSON.stringify(trace.accuracy));
  wss.close();
  client.close();
  const ok = trace.nodes.ack !== undefined && trace.nodes.lifecycleStart !== undefined && trace.nodes.firstText !== undefined && trace.accuracy.toolSteps === 1;
  if (ok) log('✅ 协议自测通过');
  else warn('⚠️ 自测结果异常，请检查 NP_VERBOSE=1 输出');
  process.exit(ok ? 0 : 1);
}

// ---------------------------------------------------------------- main
async function main() {
  log('NEXTWORK 任务执行链路性能测试 v1.0');
  log('参数:', JSON.stringify({ attach: CFG.attach, gwUrl: CFG.gwUrl, repeat: CFG.repeat, timeoutMs: CFG.timeoutMs, tasks: CFG.tasksPath }));

  if (CFG.selftest) return selftest();

  // 加载用例
  let tasks;
  try {
    let raw = fs.readFileSync(CFG.tasksPath, 'utf8');
    // 支持 .cjs 导出
    if (!raw.trim().startsWith('[') && !raw.trim().startsWith('{')) {
      // eslint-disable-next-line global-require
      tasks = require(CFG.tasksPath);
      if (Array.isArray(tasks)) tasks = tasks;
      else if (Array.isArray(tasks.tasks)) tasks = tasks.tasks;
    } else {
      tasks = JSON.parse(raw);
    }
    if (!Array.isArray(tasks) || !tasks.length) throw new Error('tasks 为空数组');
  } catch (err) {
    throw new Error(`加载用例集失败 ${CFG.tasksPath}: ${err.message}`);
  }
  log(`用例：${tasks.length} 个`);

  // 连接
  let client;
  let gatewayHandle = null;
  let ctx = { host: '', gwStartedMs: null, gwHelloMs: null, onGatewayEvent: () => {} };

  if (CFG.attach) {
    if (!CFG.gwUrl) throw new Error('NP_ATTACH=1 时须提供 NP_GW_URL（例如 ws://127.0.0.1:19877）');
    ctx.host = CFG.gwUrl;
  } else {
    const port = await pickFreePort();
    ctx.host = `ws://127.0.0.1:${port}`;
    log('拉起 headless 网关（临时 state，不影响你的真实配置）...');
    gatewayHandle = launchGateway(port, CFG.gwToken);
    // 等 spawn→ready
    const readyDeadline = Date.now() + 60000;
    while (Date.now() < readyDeadline) {
      if (gatewayHandle.isReady()) break;
      await sleep(200);
    }
    if (!gatewayHandle.isReady()) {
      gatewayHandle.child.kill('SIGKILL');
      const outTail = gatewayHandle.snapshotStdout().split('\n').slice(-15).join('\n');
      const errTail = gatewayHandle.snapshotStderr().split('\n').slice(-15).join('\n');
      throw new Error(
        `网关在 60s 内未就绪。\n----- 网关 stdout (尾) -----\n${outTail}\n----- 网关 stderr (尾) -----\n${errTail}`,
      );
    }
    ctx.gwStartedMs = Date.now() - gatewayHandle.launchedAt;
    log(`网关就绪，耗时 ${ctx.gwStartedMs}ms`);
  }

  // ws 连接
  client = new GwClient(ctx.host, CFG.gwToken, { onEvent: (f) => ctx.onGatewayEvent && ctx.onGatewayEvent(f) });
  const helloAt = Date.now();
  try {
    const hello = await client.connect(60000);
    ctx.gwHelloMs = Date.now() - helloAt;
    if (hello && hello.server) log('hello-ok — 网关版本', hello.server.version, '方法数', hello.features?.methods?.length || 0);
  } catch (err) {
    if (gatewayHandle) await gatewayHandle.shutdown();
    throw new Error(`网关握手失败：${err.message}. 提示：①网关是否在跑（NP_ATTACH=1 时）；②token 是否正确（NP_GW_TOKEN）；③NP_RUNTIME 指向是否正确。`);
  }
  log('连接建立，开始跑用例...');

  // 跑用例
  const runs = [];
  let taskNo = 0;
  for (let rep = 0; rep < CFG.repeat; rep += 1) {
    for (const task of tasks) {
      taskNo += 1;
      log(`[${taskNo}/${tasks.length * CFG.repeat}] ${task.id} ${task.name} ...`);
      const trace = await runTask(client, task, ctx);
      const n = trace.nodes;
      log(`  完成: 总 ${n.total}ms`, n.ack !== undefined ? `ack ${n.ack}ms` : '', n.firstText !== undefined ? `TTFB ${n.firstText}ms` : '', trace.accuracy.failed ? `❌ ${trace.accuracy.failReason}` : `✅ 工具${trace.accuracy.toolSteps}次`);
      // 每个用例循环结束时重置客户端（防止长期连接退化影响指标）
      runs.push(trace);
      // 顺序执行；等待一段间隔避免网关拥塞影响后续用例
      await sleep(300);
    }
  }

  log('全部用例完成，写报告...');
  const { jsonPath, mdPath } = await writeReport(runs, ctx);
  log('报告已写入:');
  log('  ', mdPath);
  log('  ', jsonPath);

  // 结论
  const failed = runs.filter((r) => r.accuracy.failed);
  const slow = runs.filter((r) => r.nodes.total > 30000);
  log(`汇总: ${runs.length} 用例, 失败 ${failed.length}, 慢(>30s) ${slow.length}`);
  for (const r of slow) log(`  ⏱ 慢用例 ${r.taskId} ${r.name} 总 ${r.nodes.total}ms`);

  client.close();
  if (gatewayHandle && !CFG.keepGateway) {
    await gatewayHandle.shutdown();
    log('headless 网关已停止。');
  }
  if (gatewayHandle && CFG.keepState) {
    log(`NP_KEEP_STATE=1，临时 state 保留：${gatewayHandle.stateDir}`);
  }
}

main().catch((err) => {
  console.error(`[${stamp()}][np-perf][fatal]`, err);
  process.exit(1);
});
