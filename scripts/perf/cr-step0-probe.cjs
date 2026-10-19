/**
 * 复杂度路由 Step 0 实测脚本（详见 docs/复杂度路由/复杂度路由接入执行计划.md §三 Step 0）
 *
 * 三件套一次跑完：
 *   0a 通道延迟 —— 对 token proxy 发 /v1/chat/completions 裸请求，记录 ttft 分布（定 classifyTimeoutMs = p90）
 *   0b 分类实测 —— 手册 §4.1 提示词 + 10 条中文真实消息，测准确率/解析失败率/耗时分布
 *   0c 候选池   —— GET /v1/models 导出 proxy 暴露的模型清单（圈 sidecar 范围）
 *
 * 前置：NextWorkDev dev app 在跑且已登录（token proxy 监听 47880~47882，无登录态会 503）。
 * 用法：node scripts/perf/cr-step0-probe.cjs
 *   CR_MODEL=x      指定测试模型（默认从 /v1/models 里挑名字含 flash 的快模型）
 *   CR_N=20         ttft 采样轮数
 *   CR_MAX_TOKENS=1024  分类请求 max_tokens（v4-flash 思考文本走 content，200 会截断 JSON）
 *   CR_ONLY=classify    只跑 0b（跳过 0a ttft 轮）
 *   CR_WAIT_MS=120000  等 proxy 上线的最长时间
 */
'use strict';

const http = require('http');

const PORT_CANDIDATES = [47880, 47881, 47882];
const DEFAULT_TIMEOUT_MS = 60_000;

// ---------- 小工具 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function postChat(port, body, { onFirstDelta } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let firstDeltaMs = null;
    let chars = 0;
    let text = '';
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        timeout: DEFAULT_TIMEOUT_MS,
      },
      (res) => {
        if (res.statusCode !== 200) {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({
            ok: false, status: res.statusCode, error: raw.slice(0, 200),
            totalMs: Date.now() - started, firstDeltaMs: null, chars: 0,
          }));
          return;
        }
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let idx = buffer.indexOf('\n\n');
          while (idx >= 0) {
            const frame = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 2);
            handleFrame(frame);
            idx = buffer.indexOf('\n\n');
          }
          // 单行无空行结尾的兜底（与 directCoworkStream 同款兼容）
          if (buffer.startsWith('data:')) {
            const line = buffer.trim();
            buffer = '';
            if (line !== 'data: [DONE]') handleFrame(line);
          }
        });
        res.on('end', () => resolve({
          ok: true, totalMs: Date.now() - started, firstDeltaMs, chars, text,
        }));
        res.on('error', () => resolve({
          ok: false, status: res.statusCode, error: 'stream_error',
          totalMs: Date.now() - started, firstDeltaMs, chars,
        }));

        function handleFrame(frame) {
          if (!frame.startsWith('data:')) return;
          const data = frame.slice(5).trim();
          if (data === '[DONE]') return;
          try {
            const parsed = JSON.parse(data);
            const delta = parsed.choices?.[0]?.delta || {};
            const piece = typeof delta.content === 'string' ? delta.content
              : (typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '');
            if (piece) {
              chars += piece.length;
              text += piece;
              if (firstDeltaMs === null) {
                firstDeltaMs = Date.now() - started;
                if (onFirstDelta) onFirstDelta(firstDeltaMs);
              }
            }
          } catch { /* 忽略无法解析的帧 */ }
        }
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => resolve({
      ok: false, status: 0, error: err.message,
      totalMs: Date.now() - started, firstDeltaMs, chars,
    }));
    req.write(payload);
    req.end();
  });
}

function getJson(port, path) {
  return new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path, timeout: 10_000 }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
        catch { resolve({ status: res.statusCode, body: raw.slice(0, 200) }); }
      });
    }).on('error', (err) => resolve({ status: 0, body: err.message }));
  });
}

function stats(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  return { n: nums.length, min: sorted[0], p50: q(0.5), p90: q(0.9), max: sorted[sorted.length - 1], mean: Math.round(mean) };
}

// ---------- 0a：通道延迟 ----------
async function probeProxyPort(waitMs) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    for (const port of PORT_CANDIDATES) {
      const r = await getJson(port, '/v1/models');
      if (r.status === 200 && Array.isArray(r.body?.data)) return { port, models: r.body.data };
      if (r.status === 503) console.log(`  [probe] port ${port}: 503（无登录态 tokens，等 app 登录恢复）`);
    }
    await sleep(2000);
  }
  return null;
}

// ---------- 0b：分类提示词（**必须与产品一字不差**：src/main/libs/agentEngine/directCoworkClassify.ts
// 的 CLASSIFY_PROMPT。2026-09-28 算法侧补丁后同步：补上「会话环境」段与「交付物重量」段——
// 同步前本探针落后两段，跑出来的准确率不代表线上行为）----------
const CLASSIFY_HISTORY_PROMPT = `你是模型路由系统的意图与复杂度分类器。只对「当前请求」输出 JSON，格式 {"category":"...","complexity":"..."}。

输入分两部分：「历史提问」仅供理解上下文，不是判定对象；「当前请求」才是判定对象。若当前请求是短指代（继续/那这个呢/改成这个呢/再X一次），按它指代的历史提问的真实任务定档；当前请求字面已足够时按它本身判。输入还可能带「会话环境」——说明本会话挂载了技能或数字员工。这只意味着任务可能涉及多步工具编排，是先验不是结论：复杂度仍以当前请求本身为准（挂了技能的会话里发“你好”依然是 simple；布置一个需要多步技能编排的任务则是 complex）。

category 枚举：qa:knowledge | code:generation | code:debugging | agent:multi_step_planning | writing:draft | summary:short | translation | reasoning:math | reasoning:analysis | chitchat
complexity 枚举：simple（一句话可答）| medium（需组织知识但不复杂）| complex（涉及代码/多步/技术深度）| reasoning（需逐步推理/权衡/证明）

注意：翻译/总结/润色/简化不是 simple——复杂度取决于被处理的内容（翻译技术文档、总结长报告应判 medium 或更高）。simple 只用于打招呼、简单事实问答、单个短句翻译。

判断「生成/制作/产出」类任务（做 PPT、写文档、做表格、生成报告、画图、做网页等）时，按「产出物的复杂度」定档，而不是按动作本身的轻重：一份完整的 PPT（多页、结构化、需排版）或一份正式文档/报告，默认 complex；只有产出物极其简单（一句话、一张图、一个极短片段）才可能降为 simple/medium。

禁止输出分析过程，直接输出 JSON。`;

// 10 条中文真实消息 + 人工标注预期（覆盖反低估陷阱 / 纯指代 / 各档位）
const CLASSIFY_CASES = [
  { name: '打招呼', user: '你好', expect: { complexity: 'simple', category: 'chitchat' } },
  { name: '简单事实', user: 'JavaScript 的闭包是什么？', expect: { complexity: ['simple', 'medium'], category: 'qa:knowledge' } },
  { name: '反低估-润色', user: '帮我把这段产品文案润色一下：我们的软件很快，功能很多，界面好看，大家快来用。', expect: { complexity: ['medium', 'complex'], category: 'writing:draft' } },
  { name: '反低估-翻译', user: '翻译这段技术文档：The gateway serializes requests through a single event loop and applies token-bucket rate limiting per session.', expect: { complexity: ['medium', 'complex'], category: 'translation' } },
  { name: '代码重构', user: '帮我重构这段代码，现在耦合太重了，改一处崩三处', expect: { complexity: 'complex', category: ['code:generation', 'code:debugging'] } },
  { name: '并发排查', user: '这个 bug 为什么只在并发的时候出现？帮我排查一下思路', expect: { complexity: ['complex', 'reasoning'], category: 'code:debugging' } },
  { name: '写周报', user: '帮我写个周报，把这几个项目的进展汇总一下', expect: { complexity: ['medium', 'complex'], category: 'writing:draft' } },
  // 2026-09-28 新增：本条的 complexity 是本次提示词补丁的验收点 —— 「帮我做一个ppt」
  // 曾判 writing:draft/simple（09-26 05:52 台账，2373ms 正常返回）→ 不升档 → 烂 PPT。
  // category 容忍 writing:draft（算法这版没改产出型任务的 category 边界，仍可能归写作）。
  { name: '做PPT（交付物重量·验收点）', user: '帮我做一个ppt，关于新能源汽车市场分析', expect: { complexity: ['complex', 'reasoning'], category: ['agent:multi_step_planning', 'writing:draft'] } },
  { name: '方案权衡', user: 'A 方案性能好但成本高，B 方案便宜但扩展性差，我们该怎么选？', expect: { complexity: ['medium', 'reasoning'], category: 'reasoning:analysis' } },
  {
    name: '纯指代（历史延续）',
    history: ['我们缓存层想换成分布式缓存', 'redis 和 memcached 怎么选'],
    user: '那这个方案呢',
    expect: { complexity: ['medium', 'complex'], category: 'any' },
  },
  { name: '总结上文', user: '总结一下上面聊的内容', expect: { complexity: ['medium'], category: 'summary:short' } },
];

function buildClassifyUserMessage(c) {
  if (!c.history?.length) return c.user;
  const lines = c.history.map((h, i) => `${i + 1}. ${h}`).join('\n');
  return `以下是用户之前问过的问题（仅供理解上下文，不是判定对象）：\n${lines}\n\n当前请求：${c.user}`;
}

function parseClassification(text) {
  if (!text) return null;
  // 我们环境实测：deepseek/qwen 的思考文本混在 content 通道、JSON 可能重复输出，
  // 手册的"首尾 {...}"法会抓到横跨串。改为括号配平提取第一个完整 JSON 对象。
  const first = text.indexOf('{');
  if (first < 0) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = first; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const candidate = text.slice(first, i + 1);
        const tryJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
        let parsed = tryJson(candidate);
        if (!parsed && candidate.includes('```')) continue; // 无意义，防御
        if (!parsed) return null;
        const complexity = ['simple', 'medium', 'complex', 'reasoning'].includes(parsed.complexity) ? parsed.complexity : null;
        const category = typeof parsed.category === 'string' ? parsed.category : null;
        return (complexity || category) ? { complexity, category } : null;
      }
    }
  }
  return null; // 无平衡对象（截断/无 JSON）
}

// ---------- 主流程 ----------
async function main() {
  const waitMs = Number(process.env.CR_WAIT_MS || 120_000);
  const rounds = Number(process.env.CR_N || 20);

  console.log('== 复杂度路由 Step 0 实测 ==');
  console.log('[probe] 等 token proxy 上线（app 需在跑且已登录）…');
  const probe = await probeProxyPort(waitMs);
  if (!probe) {
    console.error('!! token proxy 未上线（47880~47882 无响应）。先起 dev app 并确认登录，再跑本脚本。');
    process.exit(1);
  }
  const { port, models } = probe;
  console.log(`[probe] proxy 端口 = ${port}，/v1/models 返回 ${models.length} 个模型`);

  // 0c：模型清单
  const modelIds = models.map((m) => m.id || m.modelId || m.name).filter(Boolean);
  console.log('\n== 0c 候选池 ==');
  modelIds.forEach((id) => console.log(`  ${id}`));

  // 选测试模型：CR_MODEL 显式 > 名字含 flash 的 > 列表第一个
  const model = process.env.CR_MODEL
    || modelIds.find((id) => /flash|lite|turbo|mini/i.test(String(id)))
    || modelIds[0];
  if (!model) { console.error('!! 模型清单为空，无法继续'); process.exit(1); }
  console.log(`\n[0a/0b] 测试模型 = ${model}`);

  // 0a：ttft 裸请求
  let ttfts = [];
  let failures = [];
  const skipTtft = process.env.CR_ONLY === 'classify';
  if (!skipTtft) {
    console.log(`\n== 0a 通道延迟（${rounds} 轮，maxTokens=8）==`);
    for (let i = 0; i < rounds; i++) {
      const r = await postChat(port, {
        model, stream: true, max_tokens: 8,
        messages: [{ role: 'user', content: '说"好"' }],
      });
      if (r.ok && r.firstDeltaMs !== null) {
        ttfts.push(r.firstDeltaMs);
        process.stdout.write(`  #${String(i + 1).padStart(2)} ttft=${r.firstDeltaMs}ms total=${r.totalMs}ms\n`);
      } else {
        failures.push(r.error);
        console.log(`  #${String(i + 1).padStart(2)} FAIL ${r.status} ${r.error}`);
      }
      await sleep(300);
    }
  }
  const ttftStats = stats(ttfts);

  // 0b：分类实测
  const classifyMaxTokens = Number(process.env.CR_MAX_TOKENS || 1024);
  console.log(`\n== 0b 分类实测（手册 §4.1 提示词，temperature=0，max_tokens=${classifyMaxTokens}）==`);
  const results = [];
  for (const c of CLASSIFY_CASES) {
    const r = await postChat(port, {
      model, stream: true, temperature: 0, max_tokens: classifyMaxTokens,
      messages: [
        { role: 'system', content: CLASSIFY_HISTORY_PROMPT },
        { role: 'user', content: buildClassifyUserMessage(c) },
      ],
    });
    const parsed = r.ok ? parseClassification(r.text) : null;
    const hit = (v, exp) => Array.isArray(exp) ? exp.includes(v) : v === exp;
    const complexityOk = parsed ? hit(parsed.complexity, c.expect.complexity) : false;
    const categoryOk = parsed && c.expect.category !== 'any' ? hit(parsed.category, c.expect.category) : null;
    results.push({ name: c.name, latencyMs: r.firstDeltaMs ?? r.totalMs, ok: r.ok, parsed, complexityOk, categoryOk, raw: r.text });
    console.log(`  [${c.name}] ${r.ok ? 'ok' : `FAIL ${r.error}`} latency=${r.firstDeltaMs ?? r.totalMs}ms → ${parsed ? JSON.stringify(parsed) : '(解析失败)'} ${complexityOk ? '✓档位' : '✗档位'}${categoryOk === null ? '' : categoryOk ? ' ✓类' : ' ✗类'}`);
    await sleep(300);
  }
  const classifyLatencies = results.map((r) => r.latencyMs).filter((x) => typeof x === 'number');
  const complexityHits = results.filter((r) => r.complexityOk).length;
  const categoryHits = results.filter((r) => r.categoryOk === true).length;
  const categoryKnown = results.filter((r) => r.categoryOk !== null).length;
  const parseFails = results.filter((r) => r.ok && !r.parsed).length;

  // 报告
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const reportDir = `${__dirname}/reports`;
  require('fs').mkdirSync(reportDir, { recursive: true });
  const lines = [];
  lines.push(`# 复杂度路由 Step 0 实测报告（${ts}）`);
  lines.push('');
  lines.push(`- proxy 端口：${port}；测试模型：${model}；0a 轮数：${rounds}`);
  lines.push(`- 上游模式确认：看 app 日志里 \`[OpenClawTokenProxy] Using NewAPI mode\`（NewAPI）或 \`Using LobsterAI Server mode\`（公司网关）`);
  lines.push('');
  lines.push('## 0a 通道 ttft 分布（裸请求，maxTokens=8）');
  if (ttftStats) {
    lines.push(`| n | min | p50 | **p90** | max | mean | 失败 |`);
    lines.push(`|---|---|---|---|---|---|---|`);
    lines.push(`| ${ttftStats.n} | ${ttftStats.min} | ${ttftStats.p50} | **${ttftStats.p90}** | ${ttftStats.max} | ${ttftStats.mean} | ${failures.length} |`);
    lines.push('');
    lines.push(`> 建议 classifyTimeoutMs 取 p90 = **${ttftStats.p90}ms**（手册 checklist 11 口径）。失败明细：${failures.join('; ') || '无'}`);
  } else lines.push('> 全部失败，无数据。');
  lines.push('');
  lines.push('## 0b 分类实测');
  lines.push(`- 档位(complexity)命中：${complexityHits}/${results.length}（${Math.round(complexityHits / results.length * 100)}%）`);
  lines.push(`- 类别(category)命中：${categoryHits}/${categoryKnown}（${Math.round(categoryHits / Math.max(1, categoryKnown) * 100)}%）`);
  lines.push(`- 解析失败：${parseFails}/${results.length}`);
  if (stats(classifyLatencies)) {
    const s = stats(classifyLatencies);
    lines.push(`- 分类耗时：min=${s.min} p50=${s.p50} p90=${s.p90} max=${s.max}（首 delta 口径）`);
  }
  lines.push('');
  lines.push('| 用例 | 耗时ms | 输出 | 档位 | 类别 |');
  lines.push('|---|---|---|---|---|');
  results.forEach((r) => {
    lines.push(`| ${r.name} | ${r.latencyMs ?? '-'} | ${r.parsed ? JSON.stringify(r.parsed) : (r.ok ? '解析失败' : '请求失败')} | ${r.complexityOk ? '✓' : '✗'} | ${r.categoryOk === null ? '-' : r.categoryOk ? '✓' : '✗'} |`);
  });
  lines.push('');
  lines.push('## 0c 候选池（/v1/models）');
  modelIds.forEach((id) => lines.push(`- ${id}`));
  const mdPath = `${reportDir}/cr-step0-${ts}.md`;
  require('fs').writeFileSync(mdPath, lines.join('\n'), 'utf8');
  require('fs').writeFileSync(`${reportDir}/cr-step0-${ts}.json`, JSON.stringify({
    ts, port, model, ttftStats, classifyCases: results.map(({ raw, ...rest }) => ({ ...rest, raw: (raw || '').slice(0, 2000) })),
  }, null, 2), 'utf8');
  console.log(`\n报告已写：${mdPath}`);
  console.log(`\n== 结论速览 ==`);
  if (ttftStats) console.log(`  0a: ttft p90 = ${ttftStats.p90}ms → classifyTimeoutMs 建议值`);
  console.log(`  0b: 档位命中 ${complexityHits}/${results.length}，解析失败 ${parseFails}，类别命中 ${categoryHits}/${categoryKnown}`);
  console.log(`  0c: 模型 ${modelIds.length} 个，详见报告`);
}

main().catch((err) => { console.error(err); process.exit(1); });
