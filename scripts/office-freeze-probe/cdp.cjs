'use strict';
/**
 * CDP 连接与求值的公共壳（Office 冻结点实测，2026-11-27）。
 *
 * 前置：dev 由使用者自己启动，并带 `ELECTRON_REMOTE_DEBUGGING_PORT=9222`。
 * 本模块只连已存在的调试端口，绝不启动/重启应用。
 *
 * 三个踩过坑的地方，别再重犯：
 *  1. `Runtime.evaluate` 偶发 "Promise was collected"（GC），必须重试；
 *  2. 页面里 import 源码模块拿到的 store **可能不是 UI 用的那个**（vite 依赖优化重载会让
 *     模块图分裂），且**打包态根本没有 /src/... 路径**。要拿真 store 只能从 DOM 的
 *     __reactFiber$ 往上找 Provider，见 bindUiStore()；dispatch 一律用裸 action 对象；
 *  3. `cowork.currentSessionId` 在账号恢复竞态下可能为 null 而 currentSession 有值，
 *     取会话 id 一律 `currentSessionId || currentSession?.id`。
 *
 * 打包态同样可用：main.ts 的 remoteDebuggingPort 只看 ELECTRON_REMOTE_DEBUGGING_PORT，
 * 不限 isDev。启动前**必须彻底退出旧实例**（托盘退出，不是关窗口）：
 * `requestSingleInstanceLock()` 拿不到锁的新进程会直接 app.quit()，环境变量根本没被
 * 主进程读到，表现为「设了变量但 9222 不监听」。启动方式见测量方案 §4.1。
 */
const http = require('http');
const WebSocket = require('ws');

const CDP_PORT = Number(process.env.CDP_PORT || 9222);

function getJson(path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: CDP_PORT, path }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    }).on('error', reject);
  });
}

/**
 * 连上应用主页面（跳过 devtools 页）。返回 { send, evalJs, onConsole, close }。
 * onConsole(pattern, sink) 收集匹配的控制台输出，用于抓 OfficeDocDiag / SheetDiag。
 */
async function connect() {
  const targets = await getJson('/json');
  const page = targets.find(t => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!page) throw new Error('no application page on CDP port ' + CDP_PORT + ' (is dev running with the port open?)');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  const consoleSinks = [];
  ws.on('message', raw => {
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = (msg.params.args || []).map(a => a.value ?? a.description ?? '').join(' ');
      for (const sink of consoleSinks) {
        if (sink.pattern.test(text)) sink.rows.push({ t: Date.now(), text: text.slice(0, 300) });
      }
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, m => (m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)));
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await new Promise(resolve => ws.on('open', resolve));
  await send('Runtime.enable');

  const evalJs = async (expression, tries = 3) => {
    for (let i = 0; i < tries; i++) {
      try {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
      } catch (err) {
        if (i === tries - 1) throw err;
        await sleep(800);
      }
    }
  };

  return {
    send,
    evalJs,
    onConsole(pattern) {
      const sink = { pattern, rows: [] };
      consoleSinks.push(sink);
      return sink.rows;
    },
    close() { ws.close(); },
  };
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

/** 页面内 50ms 心跳探针：maxGap 即主线程最长连续无响应，是「冻结」的量化口径。 */
async function installFreezeProbe(client) {
  return client.evalJs(`(() => {
    if (window.__freezeProbe) clearInterval(window.__freezeProbe.timer);
    const p = { maxGap: 0, last: performance.now(), timer: null };
    p.timer = setInterval(() => {
      const now = performance.now();
      const gap = now - p.last;
      if (gap > p.maxGap) p.maxGap = gap;
      p.last = now;
    }, 50);
    window.__freezeProbe = p;
    return 'probe-on';
  })()`);
}

/**
 * 从 DOM fiber 向上找 UI 真正在用的 redux store，并回绑 window.__store。
 * 不做这步的话，dispatch 全都打在另一个 store 实例上：state 看着对，面板就是不渲染。
 */
async function bindUiStore(client) {
  await client.send('DOM.enable');
  await client.send('DOM.getDocument', { depth: -1 });
  const query = await client.send('DOM.performSearch', { query: '继续对话' });
  if (!query.resultCount) throw new Error('会话视图未打开：请先在应用里点开一个会话，再跑测量');
  const ids = await client.send('DOM.getSearchResults', {
    searchId: query.searchId, fromIndex: 0, toIndex: Math.min(query.resultCount, 5),
  });
  await client.send('DOM.discardSearch', { searchId: query.searchId }).catch(() => {});
  const obj = await client.send('DOM.resolveNode', { nodeId: ids.nodeIds[0] });
  const r = await client.send('Runtime.callFunctionOn', {
    objectId: obj.object.objectId,
    returnByValue: true,
    functionDeclaration: `function () {
      let el = this;
      while (el && el !== document.body) {
        const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
        if (key) {
          let fiber = el[key];
          let hops = 0;
          while (fiber && hops < 300) {
            const props = fiber.memoizedProps;
            if (props && props.store && typeof props.store.getState === 'function') {
              window.__uiStore = props.store;
              window.__store = props.store;
              const st = props.store.getState();
              return JSON.stringify({ found: true, hops, sessions: st.cowork.sessions.length,
                cur: st.cowork.currentSessionId || (st.cowork.currentSession && st.cowork.currentSession.id) });
            }
            fiber = fiber.return; hops++;
          }
          return JSON.stringify({ found: false, hops, tag: el.tagName });
        }
        el = el.parentElement;
      }
      return JSON.stringify({ found: false, reason: 'no-fiber' });
    }`,
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  const info = JSON.parse(r.result.value);
  if (!info.found) throw new Error('UI store not found: ' + r.result.value);
  return info;
}

/**
 * 打开一个文件 artifact（先关面板保证 false→true 触发挂载 effect），返回会话 id。
 *
 * 用裸 action 对象 dispatch，不 import 源码模块：dev 有 vite 的 /src/... 路径，
 * **打包态没有**（只有编译后的 assets），import 会直接失败。Redux Toolkit 的
 * action type 就是 `${slice.name}/${reducer}`，payload 形状与 action creator 一致。
 */
async function openArtifact(client, { id, filePath, fileName }) {
  return client.evalJs(`(async () => {
    const store = window.__store;
    const st = store.getState().cowork;
    const sid = st.currentSessionId || (st.currentSession && st.currentSession.id);
    if (!sid) throw new Error('no current session');
    store.dispatch({ type: 'artifact/selectArtifact', payload: null });
    store.dispatch({ type: 'artifact/closePanel', payload: { sessionId: sid } });
    await new Promise(r => setTimeout(r, 400));
    const artifact = { id: ${JSON.stringify(id)}, messageId: 'freeze-msg', sessionId: sid, type: 'document',
      title: ${JSON.stringify(fileName)}, content: '', fileName: ${JSON.stringify(fileName)},
      filePath: ${JSON.stringify(filePath)}, createdAt: Date.now(), source: 'file' };
    store.dispatch({ type: 'artifact/addArtifact', payload: { sessionId: sid, artifact } });
    store.dispatch({ type: 'artifact/selectArtifact', payload: ${JSON.stringify(id)} });
    if (window.__freezeProbe) window.__freezeProbe.maxGap = 0;
    return sid;
  })()`);
}

async function closeArtifact(client) {
  return client.evalJs(`(() => {
    window.__store.dispatch({ type: 'artifact/selectArtifact', payload: null });
    return 'closed';
  })()`);
}

module.exports = { connect, sleep, installFreezeProbe, bindUiStore, openArtifact, closeArtifact, CDP_PORT };
