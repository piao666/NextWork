#!/usr/bin/env node
/**
 * 生成「复杂度路由 Step 0→4」链路全景 .xmind（新版 XMind 2020+ 格式）。
 * 内容依据：docs/复杂度路由/ 三份文档 + commit 3ad14ad30。
 * 重跑：node scripts/gen-routing-xmind.cjs
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

let seq = 0;
function topic(title, children) {
  const t = { id: `t${++seq}`, class: 'topic', title };
  if (children && children.length) t.children = { attached: children };
  return t;
}

const root = topic('复杂度路由 · 整体链路全景（Step 0→4）', [

  topic('链路速览：一条消息的旅程', [
    topic('① 用户发纯文本消息，引擎还在启动 → tier-1 直连'),
    topic('② 发送前：小模型花 ≤2.5s 判 {category, complexity}（Step 1）'),
    topic('③ 判为 complex → 直连也升 g-5.5（Step 2）'),
    topic('④ 引擎就绪后的轮次：turn 前并行分类 → sessions.patch 换模型 → pin 住（Step 3）'),
    topic('⑤ 任何失败/超时 → 静默用默认模型，绝不阻塞主链路'),
  ]),

  topic('背景：为什么要做', [
    topic('旧三档阀门判「载荷形态」不判「语义复杂度」', [
      topic('tier-1：引擎启动中 + 纯文本 → 直连'),
      topic('插件/技能型：skill/kit 计数 > 0 → 引擎排队'),
      topic('复杂档：图片/媒体/划词 → 引擎排队'),
    ]),
    topic('病根：「帮我重构架构」和「你好」同为纯文本 → 走同一条 flash 直连'),
  ]),

  topic('Step 0｜实测定参（不改任何码）', [
    topic('作用：参数不拍脑袋，先拿自己环境的数据'),
    topic('0a 通道延迟', [
      topic('稳态 p50 1.15s / p90 1.6s → classifyTimeoutMs=2500ms'),
      topic('冷启动前 3 轮 502 / 52s / 22s（网关预热）'),
    ]),
    topic('0b 分类器实测', [
      topic('档位 7/10、类别 7/7'),
      topic('主选 deepseek-v4-flash-0731（qwen/glm 弃用）'),
    ]),
    topic('0c 候选池：19 个文本模型（LobsterAI Server 网关）'),
    topic('三个工程事实（手册里没有）', [
      topic('思考混在 content 通道 → 解析必须括号配平'),
      topic('思考长度与提示词正相关 → 压缩提示词'),
      topic('思考长度随机双峰 → 时间窗口 + 兜底是必选结构'),
    ]),
    topic('翻案：probe 截断 bug（slice 400）误诊「思考超限截断」'),
  ]),

  topic('Step 1｜分类器：只加信号，不动行为', [
    topic('产物：directCoworkClassify.ts'),
    topic('输出：{category 10 类, complexity 4 档（simple/medium/complex/reasoning）}'),
    topic('输入规则（手册 §4.2）', [
      topic('只传 user 提问，剥离 assistant 回复'),
      topic('最近 2 条 + 标注式拼接（分清历史 vs 当前）'),
    ]),
    topic('解析：括号配平提取第一个完整 JSON，读到即断流'),
    topic('挂点：DirectStart handler → 先 classify 再 runDirectTurn'),
    topic('超时/失败 → 静默落当前行为（null 兜底）'),
    topic('开关：COWORK_DIRECT_CLASSIFY=1'),
    topic('验证：CDP 驱动真机（cr-tier1-cdp-send.cjs）、单测 14/14'),
  ]),

  topic('Step 2｜direct 通道按档升模型', [
    topic('作用：冷启窗口问复杂问题，别让 flash 硬答'),
    topic('complex/reasoning 且无手选 → g-5.5（strong 档）', [
      topic('g-5.5 ttft 1.88s，比 flash 仅 +0.3s'),
    ]),
    topic('simple/medium/null → 保持默认 flash'),
    topic('开关：COWORK_DIRECT_ROUTE_TIER=1（隐含开 classify）'),
    topic('prewarm 启动预热（两次修复）', [
      topic('修复1：连接预热——冷启 3.4~7s 由预热请求自付'),
      topic('修复2：模型对齐——与 resolveDirectModel 同源解析'),
    ]),
    topic('验证：IPC 直调真机（cr-tier2-direct-ipc.cjs）'),
  ]),

  topic('Step 3｜引擎侧路由（sessions.patch 通道）', [
    topic('方案变更：params 直传通道不存在（closedObject 拒未知字段）→ 改走 sessions.patch'),
    topic('时序：分类与 gateway warm-up 并行 → 增量墙钟 ≈ 0'),
    topic('升档：complex/reasoning → ensureSessionModelForTurn 写 g-5.5'),
    topic('per-session pin', [
      topic('成功/失败都 pin → 后续轮不重复付分类费'),
      topic('pin strong → 会话中途不换模型（上下文缓存连续，cacheRead=11904）'),
    ]),
    topic('手选让位：isSessionModelUserPicked（UI 预填 ≠ 用户手选）'),
    topic('开关：COWORK_ENGINE_ROUTE_TIER=1'),
  ]),

  topic('Step 4｜规则先行 + pinning（0913 已落地并真机验证）', [
    topic('规则层前置拦截确定性消息，模型只判长尾（0913 决策⑤）'),
    topic('greeting：你好/在吗/谢谢/ok → chitchat/simple', [
      topic('跳过整个模型调用——寒暄不再付 2s+ 分类延迟与超时抽签'),
      topic('真机：result=chitchat/simple took=0ms rule=greeting'),
    ]),
    topic('short-anaphora：继续/那这个呢/改成这个 → 继承台账最近判定', [
      topic('救两类场景：模型对短指代纠结落超时长尾（§二#7）；重启后内存 pin 丢但台账还在'),
      topic('继承取最近非 null 判定（null 压真判定缺陷真机抓到后修复）'),
      topic('真机：rule=short-anaphora 继承 greeting 判定 took=0ms'),
    ]),
    topic('已知坑预案：规则位留好，等台账真实事件数据收词（不拍脑袋造规则）'),
    topic('精度护栏：锚定匹配+长度闸，规则命中没有 null 兜底保护，宁缺勿滥'),
    topic('台账 ruleId 字段：stats 延迟分位数剔除规则行'),
  ]),

  topic('安全与回滚设计', [
    topic('三层失效安全', [
      topic('逻辑层：失败静默落现状行为'),
      topic('状态层：分类结果存内存（directPendingRef），不落盘'),
      topic('引擎层：零引擎改动，回滚 = 关 flag'),
    ]),
    topic('回滚铁律：一个 Step 一个 commit，先关 flag 再 revert'),
  ]),

  topic('验证状态：端到端六场全绿', [
    topic('① prewarm status=200（模型已对齐）'),
    topic('② 引擎侧 complex：classify 2081ms 并行吸收 → sessions.patch g-5.5'),
    topic('③ 引擎侧 simple：不误升档，保持 flash'),
    topic('④ direct 侧 complex：classify → route → start g-5.5'),
    topic('⑤ direct 侧 simple：保持 flash'),
    topic('⑥ 默认回归（flag 全关）：路由日志 0 条，零介入'),
  ]),

  topic('遗留问题（0913 决策后）', [
    topic('冷态 2500ms 窗口：挂起，等台账 null 率数据（决策④，首批 44%）'),
    topic('「刚登录就发消息」503 场景未实测'),
    topic('风险接受：思考双峰 / 灰区漂移 / pin 重启即失'),
    topic('后续：C 二期 per-category / D 远期主诉→自进化闭环 / 已知坑规则收词'),
  ]),

  topic('0913 评审轮：六项决策（已拍板，实施待排）', [
    topic('①生产默认：只开引擎侧 COWORK_ENGINE_ROUTE_TIER；direct 两 flag 维持关'),
    topic('②Step 2 降级不砍：冷启窗口缩至数秒，代码维持不投入'),
    topic('③台账隐私：主诉原文 + userData 本机，不云同步'),
    topic('④冷态窗口：挂起，等台账 null 率数据'),
    topic('⑤Step 4 形态：规则先行版（短指代/寒暄/已知坑走规则表）'),
    topic('⑥per-category 选模型：二期'),
    topic('远期探索 D：主诉→自进化/记忆闭环（L1 调参→L2 规则半自动→L3 记忆/评测；L3 需新隐私决策）'),
  ]),
]);

// ─────────────────────────────────────────────────────────────
// Sheet 2：学习路径版（按"先懂什么再懂什么"排序，供新人从头学）
// 与 Sheet 1 的区别：Sheet 1 是工程复盘视角（按交付物+横切关注点），
// 适合查状态；这一张是依赖顺序视角，每个阶段标注前置概念。
// ─────────────────────────────────────────────────────────────
const learnRoot = topic('复杂度路由 · 学习路径（按此顺序读，别按 Step 号跳）', [

  topic('开始前：给初学者的一句话', [
    topic('不用先学引擎内部——整条链路刻意设计成"只调引擎接口、不动引擎代码"'),
    topic('需要懂的引擎概念只有 3 个：tier-1 直连 / sessions.patch / warm-up（阶段一会讲）'),
    topic('跟引擎的真实关系：Step 1/2 引擎不参与；Step 3 复用引擎已有接口；引擎 vendored 树零改动'),
  ]),

  topic('阶段一：三个地基概念（先建立世界观，不看代码）', [
    topic('概念 1：引擎冷启动（口径要分时代）', [
      topic('立项时实测 ~20-27s（09-10 smoke：spawn→listening 26.8s）——路由文档里的 20s 指这个'),
      topic('冷启动三刀 + 插件 lazy 优化后：裸跑 listening 4.5s/4.2s（app 侧含开销 5~10s）'),
      topic('铁证：路由真机验证时引擎 4.2s 就 ready，UI 法测不到冷启窗口，被迫改 IPC 直调'),
    ]),
    topic('概念 2：tier-1 直连（本项目的舞台）', [
      topic('引擎没就绪时，纯文本消息不等引擎'),
      topic('app 直接经 token proxy → 公司网关调模型，这条"抄近道"就是 direct 通道'),
    ]),
    topic('概念 3：旧三档阀门的问题（本项目的动机）', [
      topic('旧逻辑按"载荷形态"分流：纯文本→直连；带图片/插件→引擎'),
      topic('漏洞：判不出文本难不难——"帮我重构架构"（难）和"你好"（简单）走同一个 flash 快模型'),
      topic('本项目目标：加复杂度判断，难问题自动升强模型'),
    ]),
  ]),

  topic('阶段二：Step 0 测量（先测再写码，半天不改代码）', [
    topic('为什么先测：窗口多大、用哪个分类模型全是环境相关量，抄别人的会返工'),
    topic('三个工程事实（手册里没有，实测踩出来的）', [
      topic('思考文本混在 content 通道 → 解析必须括号配平'),
      topic('思考长度与提示词长度正相关 → 提示词要压缩'),
      topic('思考长度随机双峰 → 时间窗口 + 兜底是必选结构'),
    ]),
    topic('产出参数：2500ms 窗口 / deepseek-v4-flash 分类模型 / 19 个文本模型候选池'),
  ]),

  topic('阶段三：Step 1 分类器（读 directCoworkClassify.ts）', [
    topic('前置：阶段一的概念 2（知道 direct 通道在哪）'),
    topic('做了什么：发消息前先花 ≤2.5s 让小模型输出 {category, complexity}'),
    topic('关键设计：只加信号不动行为——先只存结果不改模型'),
    topic('为什么这样设计：准确率可独立观察，错了改提示词不伤链路'),
    topic('失败设计：超时/失败 → 静默用默认（null 兜底），绝不阻塞发送'),
    topic('验证方式：CDP 驱动真机发消息看 [CoworkDirect] classify 日志'),
  ]),

  topic('阶段四：Step 2 direct 升档（读 main.ts DirectStart）', [
    topic('前置：Step 1（有分类信号了才轮得到"动模型"）'),
    topic('做了什么：判 complex/reasoning 且用户没手选模型 → 直连改用 g-5.5'),
    topic('注意：冷启优化后窗口只有几秒，命中场景 = 启动后立刻发消息'),
    topic('升档代价：g-5.5 首字只比 flash 慢 0.3s（实测 1.88s vs 1.59s）'),
    topic('prewarm 预热：启动时发一条极小请求焐热网关（两次修复：连接预热→模型对齐）'),
    topic('仍不碰引擎：这步全在 app 侧'),
  ]),

  topic('阶段五：Step 3 引擎轮次路由（读 openclawRuntimeAdapter.ts runTurn）', [
    topic('前置：知道引擎就绪后每轮 turn 前有 sessions.patch 模型同步通道'),
    topic('跟引擎的关系在这步最直接——但依然零改引擎码', [
      topic('复用引擎已有 sessions.patch 接口把会话模型改成 g-5.5'),
      topic('原计划走引擎协议直传 → 审查发现通道不存在（closedObject 拒未知字段）→ 改走 patch'),
    ]),
    topic('两个关键机制', [
      topic('并行：分类与 warm-up 同时跑，增量墙钟 ≈ 0'),
      topic('pin：每会话只分类一次；strong 会话后续轮保持 g-5.5（上下文缓存连续）'),
    ]),
    topic('手选让位：用户真手选过模型就不路由（UI 预填 ≠ 用户手选，这是踩过的坑）'),
  ]),

  topic('阶段六：横向主题（主线学完后看）', [
    topic('安全与回滚：三层失效安全——为什么最坏情况只是退回旧行为而不是坏'),
    topic('验证证据链：六场全绿各在验什么（含 flag 全关的零介入回归）；0913 台账+规则层双真机验证'),
    topic('遗留与后续：C 二期 per-category；D 远期主诉→自进化闭环；六项决策已拍（见 Sheet 1「0913 评审轮」分支）'),
  ]),
]);

const content = [
  {
    id: 'sheet-routing',
    class: 'sheet',
    title: '链路全景（工程视角）',
    rootTopic: root,
  },
  {
    id: 'sheet-routing-learn',
    class: 'sheet',
    title: '学习路径（依赖顺序）',
    rootTopic: learnRoot,
  },
];
const metadata = { creator: { name: 'gen-routing-xmind', version: '1.0.0' } };
const manifest = { 'file-entries': { 'content.json': {}, 'metadata.json': {} } };

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmind-'));
fs.writeFileSync(path.join(tmpDir, 'content.json'), JSON.stringify(content));
fs.writeFileSync(path.join(tmpDir, 'metadata.json'), JSON.stringify(metadata));
fs.writeFileSync(path.join(tmpDir, 'manifest.json'), JSON.stringify(manifest));

const out = path.join(__dirname, '..', 'docs', '复杂度路由', '复杂度路由链路全景.xmind');
fs.rmSync(out, { force: true });

// System32 bsdtar（GNU tar 不支持 zip 格式，必须用绝对路径绕开 PATH 里的 git tar）
const BSDTAR = 'C:\\Windows\\System32\\tar.exe';
execFileSync(BSDTAR, ['--format', 'zip', '-cf', out, 'content.json', 'metadata.json', 'manifest.json'], { cwd: tmpDir });

const entries = execFileSync(BSDTAR, ['-tf', out], { encoding: 'utf8' }).trim().split(/\r?\n/);
console.log(`OK: ${out}`);
console.log(`entries: ${entries.join(', ')}`);
console.log(`topics: ${seq}`);
fs.rmSync(tmpDir, { recursive: true, force: true });
