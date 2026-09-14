/**
 * 国内 strong 档候选 ttft 实测（0914 领导评审#1：g-5.5 是海外模型，auto
 * 只从国内模型选——重测国内 strong 候选，口径对齐 §三：经 token proxy、
 * max_tokens=256、流式、记录 ttft/total）。
 * 用法：node tmp-strong-tier-ttft.cjs
 */
'use strict';
const http = require('http');

const MODELS = [
  'deepseek-v4-pro-0813',
  'qwen3.6-plus',
  'glm-5.1',
  'kimi-k2.6',
];
const ROUNDS = 5;
const PORT = 47880;

function probeOnce(model) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let ttft = null;
    let total = null;
    let chunks = 0;
    const req = http.request(
      {
        host: '127.0.0.1', port: PORT, path: '/v1/chat/completions', method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        timeout: 60000,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ model, error: `HTTP ${res.statusCode}` });
          return;
        }
        res.on('data', () => {
          chunks += 1;
          if (ttft === null) ttft = Date.now() - t0;
        });
        res.on('end', () => {
          total = Date.now() - t0;
          resolve({ model, ttft, total, chunks });
        });
      },
    );
    req.on('error', (e) => resolve({ model, error: String(e) }));
    req.on('timeout', () => { req.destroy(); resolve({ model, error: 'timeout60s' }); });
    req.end(JSON.stringify({
      model,
      stream: true,
      max_tokens: 256,
      messages: [{ role: 'user', content: '用一句话说明什么是负载均衡。' }],
    }));
  });
}

(async () => {
  for (const model of MODELS) {
    const rows = [];
    for (let i = 0; i < ROUNDS; i += 1) {
      const r = await probeOnce(model);
      rows.push(r);
      if (r.error) break;
    }
    const ok = rows.filter(r => !r.error);
    if (!ok.length) {
      console.log(`${model}: 全失败 ${rows[0]?.error}`);
      continue;
    }
    const ttfts = ok.map(r => r.ttft).sort((a, b) => a - b);
    const totals = ok.map(r => r.total).sort((a, b) => a - b);
    const med = (arr) => arr[Math.floor(arr.length / 2)];
    console.log(
      `${model}: n=${ok.length}/${ROUNDS} ` +
      `ttft min/med/max=${ttfts[0]}/${med(ttfts)}/${ttfts[ttfts.length - 1]}ms ` +
      `total med=${med(totals)}ms` +
      (ok.length < ROUNDS ? ` （${rows.length - ok.length} 轮失败）` : ''),
    );
  }
})();
