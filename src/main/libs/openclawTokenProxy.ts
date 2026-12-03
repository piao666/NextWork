import { net } from 'electron';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import {
  isLobsterAIQuotaExhaustedError,
  isPreDeductionShortOfBalanceError,
  isUpstreamContentInspectionError,
  isUpstreamEndpointClosedError,
} from '../../common/coworkErrorClassify';
import {
  AuthRefreshOutcome,
  AuthRefreshReason,
  type AuthRefreshReason as AuthRefreshReasonValue,
  type AuthTokenRefreshResult,
} from '../../shared/auth/constants';
import {
  KIMI_K3_AGENTIC_CAPABILITY,
  LOBSTERAI_CLIENT_CAPABILITIES_HEADER,
  LOBSTERAI_CLIENT_VERSION_HEADER,
} from '../../shared/providers/modelRuntimeProfiles';
import {
  listenWithLoopbackPortCandidates,
  LOOPBACK_FIXED_PORT_BASES,
  loopbackPortCandidates,
} from './loopbackFixedPort';

const PROXY_BIND_HOST = '127.0.0.1';

// ── [2026-11-16] 自测故障注入：按模型 mock 500（定时任务 Auto 兜底联调）────────
// 引擎的模型请求全部经本代理（openclaw.json 里 provider baseUrl 指向这里），这是
// 「让指定模型报错」的唯一必经之路。开关 = 本地一个 JSON 文件，代理每次请求时读
//（2s 缓存，文件一放就生效、一删就放行，不重启应用）：
//
//   { "models": ["glm-5.3"], "status": 500 }
//
// 路径：os.tmpdir()/mock-fault.json，或环境变量 OPENCLAW_MOCK_FAULT_FILE 指定。
// 文件不存在/损坏/字段不合法 = 完全放行（fail-open：自测工具坏掉不能殃及正常
// 请求）。models 匹配「短 id 相等或剥 provider 前缀后相等」，兼容
// lobsterai-server/glm-5.3 与 glm-5.3 两种形态。命中即本地构造错误响应，不转发。
const MOCK_FAULT_FILE_NAME = 'mock-fault.json';
let mockFaultFileCache: string | null | undefined;
let mockFaultSpecCache: { at: number; spec: MockFaultSpec | null } | null = null;

interface MockFaultSpec {
  models: string[];
  status: number;
}

function getMockFaultFilePath(): string {
  if (mockFaultFileCache === undefined) {
    const fromEnv = process.env.OPENCLAW_MOCK_FAULT_FILE?.trim();
    mockFaultFileCache = fromEnv || path.join(os.tmpdir(), MOCK_FAULT_FILE_NAME);
  }
  return mockFaultFileCache;
}

/** 读故障注入配置；不存在/损坏/字段不合法返回 null（= 放行）。2s 缓存防高频读盘。 */
function readMockFaultSpec(): MockFaultSpec | null {
  const file = getMockFaultFilePath();
  const now = Date.now();
  if (mockFaultSpecCache && now - mockFaultSpecCache.at < 2_000) {
    return mockFaultSpecCache.spec;
  }
  let spec: MockFaultSpec | null = null;
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        models?: unknown;
        status?: unknown;
      };
      const models = Array.isArray(raw.models)
        ? raw.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        : [];
      const status = typeof raw.status === 'number' && raw.status >= 400 && raw.status <= 599
        ? Math.floor(raw.status)
        : 500;
      if (models.length > 0) spec = { models, status };
    }
  } catch {
    spec = null;
  }
  mockFaultSpecCache = { at: now, spec };
  return spec;
}

/** 请求模型是否命中故障注入名单（短 id 相等，或剥 provider 前缀后相等）。 */
function matchesMockFaultModel(requestModel: string, faultModel: string): boolean {
  const a = requestModel.trim();
  const b = faultModel.trim();
  if (!a || !b) return false;
  if (a === b) return true;
  const shortOf = (id: string): string => (id.includes('/') ? id.slice(id.indexOf('/') + 1) : id);
  return shortOf(a) === shortOf(b);
}

/** 从已收集的请求 body 解析 model 字段（chat/completions 与 /v1/messages 两种形态）。 */
function parseRequestBodyModel(body: unknown): string | null {
  if (!Buffer.isBuffer(body)) return null;
  try {
    const parsed = JSON.parse(body.toString('utf8')) as { model?: unknown };
    return typeof parsed.model === 'string' ? parsed.model : null;
  } catch {
    return null;
  }
}

/**
 * 故障注入检查入口：命中名单 → 本地构造错误响应并写回，返回 true（调用方短路，
 * 不转发上游）。没命中/没配置返回 false。
 */
function tryMockFaultInjection(body: unknown, res: http.ServerResponse): boolean {
  const spec = readMockFaultSpec();
  if (!spec) return false;
  const model = parseRequestBodyModel(body);
  if (!model) return false;
  const hit = spec.models.some(faultModel => matchesMockFaultModel(model, faultModel));
  if (!hit) return false;
  console.warn(
    `[OpenClawTokenProxy] MOCK FAULT INJECTED: model=${model} → ${spec.status} `
    + `(mock-fault.json, remove the file to stop injecting)`,
  );
  res.writeHead(spec.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: {
      message: `[mock-fault] Upstream request for model "${model}" failed with status ${spec.status} (injected by local mock-fault.json for scheduled-task auto-fallback testing).`,
      type: 'server_error',
      code: spec.status,
    },
  }));
  return true;
}
/**
 * 欠费证据的保鲜窗口。
 *
 * 30_000 原是照「一次瞬时抖动」定的，但**余额/额度不足是持续状态**：余额为 0 不会
 * 30 秒后自己恢复；而引擎从收到上游 403 到发出 chat.error 要过一整段请求超时，
 * 常常把 30 秒窗口耗光 —— 证据还没被读就过期，等于没记。
 * 2026-09-26 客户机实证：cron run 报 `failoverReason:"auth"` 的那次，上游 403 原文是
 * 「用户额度不足, 剩余额度: ¥0.000000」，证据没能活到判定时刻，于是被判成登录过期。
 * 放宽到 5 分钟。证据仍是「取出即清」（consume），只会作用于紧随其后的第一条错误。
 */
const RECENT_QUOTA_ERROR_TTL_MS = 300_000;

/**
 * `ModelRequestFailed` 那条**宽兜底**翻案时要求的证据新鲜度（60s）。
 *
 * 与 RECENT_QUOTA_ERROR_TTL_MS 的 5 分钟宽窗口并存，因为两者的判据强度不同：
 * 审核证据要翻的那条 key 若是窄判据（RequestParameterInvalid），宽窗口只会多救
 * 几次真审核；但 ModelRequestFailed 是任何 `LLM request failed.` 都落的兜底，
 * 本身零区分度，全靠「证据刚产生」定案 —— 窗口放宽就会把紧随其后的一次无关失败
 * 误报成审核拒绝。60s 的依据是自愈链的重试间隔（1s/2s/4s）加单次请求耗时。
 */
export const CONTENT_INSPECTION_FRESHNESS_MS = 60_000;

/**
 * 「上游 endpoint 已关闭」证据的保鲜窗口。
 *
 * 与审核证据取同一个宽窗口（5 分钟）的理由也一样：这条证据只配 `RequestParameterInvalid`
 * 那条**窄判据** —— 引擎只在 400/schema 类失败上给这个 key，误命中的机会本来就低。
 *
 * 不取更长的窗口（比如「一直到下次成功」）：端点重新开放后，用户紧接着撞上的一次真
 * 400（请求体确实有问题）会被旧证据翻案成「模型不可用」，把用户支去换模型。
 */
export const ENDPOINT_CLOSED_FRESHNESS_MS = RECENT_QUOTA_ERROR_TTL_MS;
/**
 * [2026-11-27] 断流证据（late_completion_after_downstream_close）的新鲜窗口。
 * final 的 history 兜底同步在断流后几秒内到达，60s 富余；不取 5 分钟那种宽窗
 * ——断流指纹本身不带会话身份，窗口越长，别的会话的断流被误对到 cron 轮头上
 * 的机会越大（后果只是多补跑一轮，但没必要放那么宽）。
 */
export const PROXY_STREAM_TRUNCATION_FRESHNESS_MS = 60_000;

/**
 * 【2026-12-03】代理转发上游的两道超时。此前 `forwardRequest` 的 `net.fetch` 不带任何
 * 中止信号，读流循环也没有空闲看门狗 —— 上游一旦吊住，这个请求就永远挂着。
 *
 * 现场（诊断包「docx 简述周五北京天气-超时无模型名」，Win 测试机 1.2.1）：19:27:39
 * 代理把一次 qwen3.6-plus 请求转发给上游，之后引擎与代理两边都再没有这次请求的
 * 任何记录 —— 没有响应、没有错误、也没有超时。那一轮于是白挂 58 分钟，直到被
 * 1 小时的任务硬上限掐掉，一个字都没产出。
 *
 * 为什么代理这边必须自己兜：引擎侧日志虽然写着 `timeoutMs=600000`，但那个值只在
 * 配置了网络代理策略时才经 dispatcher 生效（见 openclaw fetch-guard.ts 里
 * `...(dispatcher ? { dispatcher } : {})` 那段）；现场是 `proxy=none`，请求上实际
 * 没有任何超时。两段都没有保护，任何一段补上都能避免这种白等。
 *
 * 取值：比引擎侧的模型超时（openclawConfigSync 的
 * `OPENCLAW_LOBSTERAI_MODEL_TIMEOUT_SECONDS = 600`，此处不 import —— 那个模块已经
 * import 了本文件，反向引用会形成循环依赖）**宽 60 秒**。让引擎先超时：它知道这一轮
 * 还要不要继续，能正常落「模型响应超时」并带重试入口；代理这道只是引擎超时失效时的
 * 兜底，不该抢在引擎前面把请求掐断。两个值要一起改。
 */
const UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS = 660_000;
/**
 * 流式响应的**空闲**上限：上游回完响应头之后，连续这么久一个字节都不吐就断开。
 * 与上面同值 —— 正常的模型请求在首包之前本来就可能思考几十秒到几分钟，取短了会
 * 误杀「还在思考」的健康请求；取与整体上限相同，只兜「彻底不回数据」这一种形态。
 * 每收到一块数据就重置，所以长输出不受影响。
 */
const UPSTREAM_STREAM_IDLE_TIMEOUT_MS = UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS;
/** 超时发生时写给下游的原因，进引擎日志，便于与上游真错误区分。 */
const UPSTREAM_TIMEOUT_ERROR_CODE = 'ETIMEDOUT';
function createUpstreamTimeoutError(stage: 'headers' | 'idle'): Error {
  const error = new Error(
    `OpenClawTokenProxy upstream ${stage === 'headers' ? 'response headers' : 'stream idle'}`
    + ` timed out after ${stage === 'headers' ? UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS : UPSTREAM_STREAM_IDLE_TIMEOUT_MS}ms`,
  );
  (error as Error & { code?: string }).code = UPSTREAM_TIMEOUT_ERROR_CODE;
  return error;
}
const GEMINI_FALLBACK_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';
/**
 * 「本机侧」的传输失败 —— 重试一次有意义，也据此给下游 `retryable` 与 503。
 *
 * `ERR_INTERNET_DISCONNECTED` / `ERR_NETWORK_CHANGED` 是 2026-10-19 补的：客户机
 * 睡眠 39 分钟后唤醒、网卡还没恢复，Chromium 在任何 TCP/TLS 之前就判「断网」，
 * 于是这两个码成了**「唤醒窗口撞上定时任务」**时最常见的一对。原先它们不在名单里，
 * 后果有三层（同日客户诊断包 992153c9 实机）：
 *   ① 不重试、不给 `Retry-After`；
 *   ② 状态码落到 502（而非 503），下游只能按 HTTP 语义猜；
 *   ③ `getTransportErrorCode` 同样取不到码（下面这条正则也漏了它们），于是响应体里
 *      连 `code` 字段都没有，只剩一句 'Token proxy upstream error' —— **「本机断网」
 *      这个事实就是在出口这一步丢的**：引擎随后把它判成 `reason=timeout`，客户端再按
 *      `\b50[023]\b` 判成「服务端出现错误，请稍后重试。」，把用户送去怀疑后端（那一次
 *      真的来回查了两轮，后端翻遍消费记录才发现 09:00–09:16 一笔都没有）。
 */
const TRANSIENT_UPSTREAM_CONNECT_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NETWORK_CHANGED',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const CHROMIUM_CONNECT_ERROR_CODE_RE = /\b(ERR_(?:ADDRESS_UNREACHABLE|CONNECTION_REFUSED|CONNECTION_TIMED_OUT|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED))\b/i;

let proxyServer: http.Server | null = null;
let proxyPort: number | null = null;
let recentQuotaError: OpenClawTokenProxyQuotaError | null = null;
let recentContentInspectionError: OpenClawTokenProxyContentInspectionError | null = null;
let recentEndpointClosedError: OpenClawTokenProxyEndpointClosedError | null = null;
/**
 * [2026-11-27] 最近一次「上游迟到完成、下游早关」断流的时刻。现场（09:50/09:55
 * 两轮，各 13/10 字符即断）：模型侧 43 个流事件跑完（terminal=done），引擎↔proxy
 * 的连接却在 0.7-0.8s 就关闭 → 引擎收到短尸后干净收流（isError=false）→ 轮被
 * 结算成「成功 · 无内容」，cron 任务从此进入「永远成功、永远没产出」的循环。消费方
 * （adapter 的断流截断闸）靠时间窗对号：final 兜底同步在断流后几秒内到达，60s
 * 窗口足够覆盖；同机并发的别的会话断流可能被误对到 cron 轮头上——后果只是多补跑
 * 一轮（预算内，良性），反向（漏判）不会发生。纯时刻戳，不带会话身份。
 */
let recentProxyStreamTruncationAtMs: number | null = null;
let proxyConfig: OpenClawTokenProxyConfig | null = null;
let proxyStopping = false;

/**
 * ── 上下文膨胀观测（2026-09-28 加，只观测，不改变转发行为）──────────────
 *
 * 引擎把「一轮 turn 内的每次模型调用」都打到这个 proxy 上，而一轮 turn 里会串好几次
 * 调用：模型发 tool_call → 引擎执行（含自动跟随的 web_fetch 抓网页全文）→ 结果并进
 * 下一轮 prompt → 再调模型。**请求体于是轮轮变大，单轮耗时跟着涨**。
 *
 * 2026-09-28 实机（钉钉私聊 f1195055 的「科技早报」那一轮，就是用户截的那张图）实测：
 *   14:37:04  188KB  → 17.2s（898 个 SSE 事件）
 *   14:37:23  238KB  → 18.1s（901 个）
 *   14:37:44  318KB  → 52.8s（2609 个）  ← 界面显示「模型仍在响应…1m 3s」
 * 那一轮 14:37:43 模型一次发了 4 个 tool_call，引擎跟了 4 个 web_fetch
 *（工具 ID 形态 `tool_search_code:call_xxx:web_fetch:N`），抓回的网页全文全部累加进
 * 下一次请求 —— 188→238→318KB 就是这么来的。
 *
 * 为什么要 burst 计数：本 proxy 只看得到 HTTP 请求，**拿不到 sessionId / runId**。
 * 单看一句 `bytes=` 既分不清谁是谁，也看不出「一轮抓了几个网页」。于是按时间把连续
 * 的请求归成一串（同一 turn 内两次调用间隔只有几十秒，实测 19s / 21s），用
 * burstRequest 标出这是本串第几次、burstCumulativeBytes 标出累计体积 —— 这两个数
 * 连起来看，膨胀形状一眼可辨。
 *
 * ⚠️ 已知不精确处：两个会话同时跑时会被算进同一串。gap 阈值取大正是为了不把一轮
 * turn 拆成两串（宁可偶尔合并，也不要拆散）。所以这行日志只用来**发现**问题，
 * 不要拿单个数字出结论。
 */
const PROXY_REQUEST_BURST_GAP_MS = 120_000;
const proxyRequestBurstState = {
  lastRequestAtMs: 0,
  requestIndex: 0,
  cumulativeBytes: 0,
};

/**
 * 从请求体里数出「已经堆进 context 的工具结果条数」。
 *
 * role === 'tool' 的消息就是历次工具执行回灌给模型的结果（网页全文、命令输出…），
 * 条数直接反映这一轮 turn 已经往上下文里塞了多少东西 —— 比只看字节数更能说明
 * 「是不是某一类任务在猛抓网页」。
 *
 * 解析失败一律返回 -1：本 proxy 也转发非 chat 的请求（body 只有几十字节），那些本来
 * 就数不出 messages，返回 -1 是为了明确区分「数不出来」和「就是 0 条」。
 * 体积已在几百 KB 级别，一次 JSON.parse 的几毫秒相对单轮几十秒可以忽略。
 */
const summarizeProxyRequestBody = (
  body: Buffer,
): { messageCount: number; toolMessageCount: number; model: string } => {
  try {
    const parsed = JSON.parse(body.toString('utf8')) as { model?: unknown; messages?: unknown };
    const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
    let toolMessageCount = 0;
    for (const message of messages) {
      if (
        message
        && typeof message === 'object'
        && (message as { role?: unknown }).role === 'tool'
      ) {
        toolMessageCount += 1;
      }
    }
    return {
      messageCount: messages.length,
      toolMessageCount,
      model: typeof parsed.model === 'string' ? parsed.model : '(unknown)',
    };
  } catch {
    return { messageCount: -1, toolMessageCount: -1, model: '(unparsable)' };
  }
};

/**
 * 请求体 dump 的轮转上限。每个文件 80KB~1MB（含 system prompt 与 tools schema），
 * 20 个封顶 ≈ 最坏 20MB，且只在 4xx 时产生 —— 出问题的排障期远到不了上限。
 */
const PROXY_REQUEST_DUMP_KEEP = 20;
const PROXY_REQUEST_DUMP_PREFIX = 'proxy-request-dump-';

/**
 * 上游 4xx 时把**原样发出的请求体**落盘（原始 body，不含后续任何补救改动）。
 *
 * 取证价值见 OpenClawTokenProxyConfig.getRequestDumpDir 的注释 —— 一句话：
 * 「我们发出去的 body 里有没有 X 字段」这类定责问题，以后拿文件说话。
 * 失败静默：取证绝不能反过来弄挂转发主路径。
 */
function dumpUpstreamRejectedRequestBody(
  requestBody: Buffer,
  upstreamUrl: string,
  status: number,
): void {
  if (!requestDumpDirGetter) return;
  let dir: string | null = null;
  try {
    dir = requestDumpDirGetter();
  } catch {
    return;
  }
  if (!dir) return;

  try {
    fs.mkdirSync(dir, { recursive: true });
    const shape = summarizeProxyRequestBody(requestBody);
    const stamp = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const fileName = `${PROXY_REQUEST_DUMP_PREFIX}`
      + `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`
      + `-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
      + `-${shape.model.replace(/[^A-Za-z0-9._-]+/g, '_')}`
      + `-${status}.log`;
    const header = [
      `# proxy request dump @ ${stamp.toISOString()}`,
      `# upstream=${upstreamUrl}`,
      `# status=${status} bytes=${requestBody.length}`
      + ` messages=${shape.messageCount} toolMessages=${shape.toolMessageCount}`,
      '# body below is exactly what we sent to the upstream (pre-any-retry-fix)',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(dir, fileName), header + requestBody.toString('utf8'));

    const dumps = fs.readdirSync(dir)
      .filter((name) => name.startsWith(PROXY_REQUEST_DUMP_PREFIX))
      .sort();
    for (const stale of dumps.slice(0, Math.max(0, dumps.length - PROXY_REQUEST_DUMP_KEEP))) {
      try {
        fs.unlinkSync(path.join(dir, stale));
      } catch {
        // 单个删除失败不挡其余轮转
      }
    }
  } catch (error) {
    console.warn('[OpenClawTokenProxy] failed to dump rejected request body:', error);
  }
}

// Injected dependencies
let tokenGetter: (() => { accessToken: string; refreshToken: string } | null) | null = null;
let tokenRefresher: (
  (reason: AuthRefreshReasonValue) => Promise<AuthTokenRefreshResult>
) | null = null;
let serverBaseUrlGetter: (() => string) | null = null;
let newapiConfigGetter: (() => { apiUrl: string; apiKey: string } | null) | null = null;
let clientVersionGetter: (() => string) | null = null;
let serverModelsGetter: (() => { modelId: string }[]) | null = null;
let requestDumpDirGetter: (() => string | null) | null = null;

export type OpenClawTokenProxyConfig = {
  getAuthTokens: () => { accessToken: string; refreshToken: string } | null;
  refreshToken: (reason: AuthRefreshReasonValue) => Promise<AuthTokenRefreshResult>;
  getServerBaseUrl: () => string;
  getNewapiConfig?: () => { apiUrl: string; apiKey: string } | null;
  getClientVersion: () => string;
  /**
   * Known server-side model ids. Used to answer OpenClaw's cron preflight
   * `GET /v1/models` probe locally without forwarding to an upstream endpoint
   * that the LobsterAI server does not implement (the server exposes model
   * lists via `/api/models/available`, not the OpenAI-compatible `/v1/models`).
   * Returning any 200 here satisfies the preflight (it treats any HTTP
   * response as "endpoint alive"), so cron runs are no longer skipped.
   */
  getServerModels?: () => { modelId: string }[];
  /**
   * 上游 4xx 时把**原样发出的请求体**落盘的目录（app 日志目录）。不提供就不落。
   *
   * 2026-11-09/10 的 kimi-k2.5 thinking_budget 注入之争（诊断包两个 + 钉钉包一个）
   * 逼出来的能力：客户端从不落完整请求体（隐私+体积），proxy 日志只有
   * `bytes=84455 messages=2 model=...` 概要，于是「我们发出去的 body 里到底有没有
   * thinking_budget」这个定责问题，客户端侧拿不出原文。落盘后文件名形如
   * `proxy-request-dump-<时间>-<model>-<status>.log`，`*.log` 命名让它随
   * sessionDiagnostics 的 app 日志源自动进诊断包。只在上游明确拒了（4xx）时才写，
   * 轮转上限见 PROXY_REQUEST_DUMP_KEEP，正常流量零开销。
   */
  getRequestDumpDir?: () => string | null;
  onUnexpectedClose?: () => void;
};

/**
 * 上游因「额度不足」拒了请求的现场证据。
 *
 * 这个 proxy 是引擎与上游之间的中间层，**上游的响应体只在这里完整出现过一次** ——
 * 引擎的 failover 层会把原文洗成 `LLM request failed.`（见 openclawRuntimeAdapter
 * 的 resolveOpenClawRuntimeError），下游再想判「到底是哪一种余额不足」就只能靠这份证据。
 */
type OpenClawTokenProxyQuotaError = {
  message: string;
  code?: string | number;
  capturedAt: number;
  /**
   * 「账上还有钱，只是不够**这一轮**」这一面。
   *
   * ⚠️ 上游对「真没钱」和「余额够别的、只是不够这轮」回的是**同一段预扣费话术**
   * （`预扣费额度失败, 用户剩余额度: ¥x, 需要预扣费额度: ¥y`），字面上分不出来，
   * 只有两个金额的数值比较能分开 —— 判据在 common/coworkErrorClassify 的
   * isPreDeductionShortOfBalanceError，这里只负责把结论留住。
   *
   * 为什么要落在取证当场、而不是让每个下游自己拿 message 再判一遍：可搜文本是
   * `message + code + 整段 payload` 拼出来的，而 `message` 字段本身可能被上游
   * 截断（金额只剩一半时就退化成「真没钱」，判出相反的结论）。留成布尔值最稳。
   *
   * 消费方（2026-10-13 起）：resolveOpenClawRuntimeError 用它决定会话/详情页该说
   * 「换便宜模型」还是「请充值」；modelUnavailable 的两个换模型判据用它放行。
   * 两面文案的完整分歧见 docs/error/2026-10-13-定时任务余额不足两面文案不一致.md。
   */
  preDeductionShortOfBalance?: boolean;
};

/**
 * 上游内容安全审核拒绝的现场证据（2026-09-28）。
 *
 * 和上面的 quota 证据是同一个套路、同一个理由：**上游原文只在这里出现过一次**。
 * 上游对流式请求回 `400 {"code":"data_inspection_failed", ...}`，而引擎的 failover
 * 层把 HTTP 400 一律判成 `failoverReason:"format"` + `providerRuntimeFailureKind:"schema"`，
 * 发到 app 时上游原文已经丢光（只剩「provider rejected the request schema or tool
 * payload」）。没有这份证据，归类器就只能照那句模板说「请求内容异常，请重新发送」，
 * 而重发必然再被拦。判据的完整推导见 coworkErrorClassify 的
 * isUpstreamContentInspectionError 注释。
 *
 * ⚠️ 与 quota 证据的**关键区别：读取方只读不消费**（peek，见
 * peekRecentOpenClawTokenProxyContentInspectionError）。同一份失败会被好几个出口
 * 各归类一次（lifecycle 兜底 / chat error / chat.final 兜底 / cron 终态），
 * 「取一次就清」会变成谁先跑到谁说了算 —— quota 那条已经在这上面栽过，注释见
 * openclawRuntimeAdapter 的 resolveOpenClawRuntimeError。过期一律交给 TTL。
 */
type OpenClawTokenProxyContentInspectionError = {
  /** 上游给的判词原文（含 DataInspectionFailed），仅用于日志与判据。 */
  message: string;
  capturedAt: number;
};

/**
 * 上游把这个模型的 endpoint 关掉的现场证据（2026-11-05）。
 *
 * 与上面两条同一个套路、同一个理由：上游原文只在 proxy 这里完整出现过一次，
 * 引擎的 failover 层把 400 洗成 `provider rejected the request schema or tool payload`，
 * 下游连「是端点关了」这个事实都拿不到。判据的完整推导见 coworkErrorClassify 的
 * isUpstreamEndpointClosedError 注释。
 *
 * 读取方只读不消费（peek）：同一份失败会被好几个出口各归类一次（会话错误条 /
 * 定时任务终态 / 运行历史追加判词），谁先跑到谁清就会让其余出口说成别的判词。
 * 过期交给 TTL。
 *
 * 与内容审核证据的区别：这条证据要翻的是一片**常见形态**（400），所以它只在
 * RequestParameterInvalid 那条窄判据上翻案，且窗口不能太长 —— 见
 * ENDPOINT_CLOSED_FRESHNESS_MS。
 */
type OpenClawTokenProxyEndpointClosedError = {
  /** 上游给的判词原文（含 ClosedEndpoint），仅用于日志与判据。 */
  message: string;
  capturedAt: number;
};

export function startOpenClawTokenProxy(config: OpenClawTokenProxyConfig): Promise<{ port: number }> {
  proxyStopping = false;
  proxyConfig = config;
  tokenGetter = config.getAuthTokens;
  tokenRefresher = config.refreshToken;
  serverBaseUrlGetter = config.getServerBaseUrl;
  newapiConfigGetter = config.getNewapiConfig || null;
  clientVersionGetter = config.getClientVersion;
  serverModelsGetter = config.getServerModels || null;
  requestDumpDirGetter = config.getRequestDumpDir || null;

  return new Promise((resolve, reject) => {
    if (proxyServer) {
      if (proxyPort) {
        resolve({ port: proxyPort });
        return;
      }
      reject(new Error('Token proxy is starting'));
      return;
    }

    const server = http.createServer(handleRequest);

    server.on('close', () => {
      if (proxyServer === server) {
        proxyServer = null;
        proxyPort = null;
        const stoppedIntentionally = proxyStopping;
        proxyStopping = false;
        if (stoppedIntentionally) {
          console.log('[OpenClawTokenProxy] stopped');
          return;
        }
        console.warn('[OpenClawTokenProxy] stopped unexpectedly');
        queueMicrotask(() => proxyConfig?.onUnexpectedClose?.());
      }
    });

    // Fixed candidate ports keep the proxy port (and therefore the engine
    // config's lobsterai-server baseUrl) stable across restarts; random ports
    // made every boot look like a config change and re-triggered the engine's
    // full startup preflight. Busy candidates fall through to an OS-assigned
    // port — same behavior as the old listen(0).
    listenWithLoopbackPortCandidates(
      server,
      PROXY_BIND_HOST,
      loopbackPortCandidates(LOOPBACK_FIXED_PORT_BASES.openClawTokenProxy),
    ).then(
      (port) => {
        server.on('error', (err) => {
          console.error('[OpenClawTokenProxy] server error:', err);
        });
        proxyPort = port;
        proxyServer = server;
        console.log(`[OpenClawTokenProxy] started on ${PROXY_BIND_HOST}:${port}`);
        resolve({ port });
      },
      (err) => {
        reject(err);
      },
    );
  });
}

export function stopOpenClawTokenProxy(): void {
  if (proxyServer) {
    proxyStopping = true;
    proxyServer.close();
    recentQuotaError = null;
    recentContentInspectionError = null;
    recentEndpointClosedError = null;
    newapiConfigGetter = null;
    clientVersionGetter = null;
    serverModelsGetter = null;
  }
}

export function getOpenClawTokenProxyPort(): number | null {
  return proxyServer?.listening ? proxyPort : null;
}

export function isOpenClawTokenProxyRunning(): boolean {
  return proxyServer?.listening === true && proxyPort !== null;
}

export async function restartOpenClawTokenProxy(): Promise<{ port: number }> {
  if (isOpenClawTokenProxyRunning() && proxyPort) {
    return { port: proxyPort };
  }
  if (!proxyConfig) {
    throw new Error('Token proxy has not been configured');
  }
  return startOpenClawTokenProxy(proxyConfig);
}

export function consumeRecentOpenClawTokenProxyQuotaError(
  now = Date.now(),
): OpenClawTokenProxyQuotaError | null {
  const error = recentQuotaError;
  recentQuotaError = null;
  if (!error) {
    return null;
  }
  if (now - error.capturedAt > RECENT_QUOTA_ERROR_TTL_MS) {
    return null;
  }
  return error;
}

/**
 * 读最近一次「上游因额度不足拒了请求」的证据 —— **只读不消费**。
 *
 * 与 consume 版的分工：consume 那条是主归类链路（`LLM request failed.` 一族）在用的，
 * 语义是「这条证据归这一次判定」。这个 peek 版是给**模型类错误**的欠费翻案用的
 * （`resolveOpenClawRuntimeError` 里 `Unknown model: lobsterai-server/…` 那段）：
 * 两种归类可能落在同一份失败上，用 consume 会变成谁先跑到谁把证据拿走，另一处就说成
 * 别的判词 —— 2026-09-28 那次「会话错误条说登录过期、定时任务详情页说余额不足」正是
 * 这么来的。过期交给 TTL，调用方不要自己清。
 */
export function peekRecentOpenClawTokenProxyQuotaError(
  now = Date.now(),
): OpenClawTokenProxyQuotaError | null {
  const error = recentQuotaError;
  if (!error) {
    return null;
  }
  if (now - error.capturedAt > RECENT_QUOTA_ERROR_TTL_MS) {
    return null;
  }
  return error;
}

/**
 * 读最近一次「上游内容安全审核拒绝」的证据 —— **只读不消费**（理由见
 * OpenClawTokenProxyContentInspectionError 的注释）。返回 null 表示窗口内没有
 * 这样一次拒绝。调用方（resolveOpenClawRuntimeError）不要自己再清它。
 *
 * `maxAgeMs` 缺省用 5 分钟那个宽窗口，两档的用途不同（2026-10-21 加第二档）：
 *   - 宽窗口（缺省）：配 `RequestParameterInvalid` 那条**窄判据** —— 它认的是引擎
 *     合成的 schema 模板，本身几乎不会误命中，窗口放宽只会多救几次真审核。
 *   - 窄窗口（CONTENT_INSPECTION_FRESHNESS_MS）：配 `ModelRequestFailed` 那条
 *     **宽兜底**，理由见该常量的注释。
 */
export function peekRecentOpenClawTokenProxyContentInspectionError(
  now = Date.now(),
  maxAgeMs = RECENT_QUOTA_ERROR_TTL_MS,
): OpenClawTokenProxyContentInspectionError | null {
  const error = recentContentInspectionError;
  if (!error) {
    return null;
  }
  if (now - error.capturedAt > maxAgeMs) {
    return null;
  }
  return error;
}

/**
 * 只读「刚刚发生」的审核证据（CONTENT_INSPECTION_FRESHNESS_MS 窗口内）。
 *
 * 单独开这个入口，是为了让**宽兜底 key（ModelRequestFailed）的翻案**一眼能看出
 * 用的是窄窗口 —— 调用点写成 `peekFresh…()` 就不必再传一个容易看漏的数字。
 */
export function peekFreshOpenClawTokenProxyContentInspectionError(
  now = Date.now(),
): OpenClawTokenProxyContentInspectionError | null {
  return peekRecentOpenClawTokenProxyContentInspectionError(now, CONTENT_INSPECTION_FRESHNESS_MS);
}

/**
 * 读最近一次「上游把模型 endpoint 关了」的证据 —— **只读不消费**（理由见
 * OpenClawTokenProxyEndpointClosedError 的注释）。窗口用 ENDPOINT_CLOSED_FRESHNESS_MS。
 *
 * 消费方有两处，都必须读同一条证据，否则会出现「会话说模型不可用、定时任务说
 * 请求内容异常」的两句话（这正是 quota 证据 2026-09-28 栽过的坑）：
 *   - openclawRuntimeAdapter 的 resolveOpenClawRuntimeError：把 RequestParameterInvalid
 *     翻案成 ModelUnavailable
 *   - scheduledTask/modelUnavailable：让定时任务的换模型闸认领这次失败
 */
export function peekFreshOpenClawTokenProxyEndpointClosedError(
  now = Date.now(),
): OpenClawTokenProxyEndpointClosedError | null {
  const error = recentEndpointClosedError;
  if (!error) {
    return null;
  }
  if (now - error.capturedAt > ENDPOINT_CLOSED_FRESHNESS_MS) {
    return null;
  }
  return error;
}

/**
 * [2026-11-27] 最近是否有「上游迟到完成、下游早关」的断流（60s 窗口）。消费方是
 * adapter 的断流截断闸：cron 轮 final 的可见文本超短 + 本证据在场 ⇒ 这轮被断流
 * 掐成残躯，不是模型正常收尾 ⇒ 删残躯 + 强制补跑（绕频率闸）。见
 * recentProxyStreamTruncationAtMs 的注释（语义、误对后果都写在那）。
 */
export function peekRecentProxyStreamTruncation(now = Date.now()): boolean {
  return recentProxyStreamTruncationAtMs !== null
    && now - recentProxyStreamTruncationAtMs <= PROXY_STREAM_TRUNCATION_FRESHNESS_MS;
}

function collectRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * LobsterAI Server 的上游 403 既可能是「access token 过期」，也可能是网关层直接拒绝，
 * 两种都值得先换一次 token 再试，所以这里把 403 与 401 一并视为刷新信号。
 *
 * 坑：与 coworkOpenAICompatProxy.ts 里的同名判断 shouldRefreshProxyToken **语义相反** ——
 * 那边对 LobsterAI Server 的 403 明确「不刷新」（只认 401），只有非 LobsterAI provider
 * 才认 403。两条 proxy 打的是同一批上游却对 403 判然相反，改这里之前先确认另一条的行为，
 * 否则会出现「一条在刷新、一条在干等」的错位。
 */
function shouldRefreshLobsterAIToken(status: number): boolean {
  return status === 401 || status === 403;
}

function isTemporaryAuthRefreshFailure(result: AuthTokenRefreshResult): boolean {
  return result.outcome === AuthRefreshOutcome.TransientFailure;
}

/**
 * 本地自造的 503 —— **不是上游返回的**。
 *
 * 上游那一步的结果是 403（见调用点的 `received ${status}` 日志），这里把「刷新也没成功」
 * 包装成 503 + Retry-After 交回引擎，语义是「稍后重试」。
 *
 * 排查时的坑：日志里会同时出现「上游 received 403」和「HTTP 503 Login verification is
 * temporarily unavailable」，很容易顺着 503 去查后端；后端从头到尾只回过 403，这个 503
 * 是代理层生成的。
 *
 * 它是否出现，取决于 authSessionManager 对刷新失败的定性：只有 TransientFailure 才走到
 * 这里。若上游 403 的同时刷新也 403（这对凭证确已作废），该分支就会永远成立 —— 引擎无限
 * 重试、界面永远停在「暂时不可用」，用户拿不到任何自救入口。定性逻辑与阈值见
 * authSessionManager.ts 的 REFRESH_REJECTION_TERMINAL_THRESHOLD。
 */
function writeTemporaryAuthRefreshFailure(res: http.ServerResponse): void {
  res.writeHead(503, {
    'Content-Type': 'application/json',
    'Retry-After': '1',
  });
  res.end(JSON.stringify({
    error: {
      message: 'Login verification is temporarily unavailable. Please retry.',
      type: 'service_unavailable',
      code: 'auth_refresh_temporarily_unavailable',
    },
  }));
}

function getTransportErrorCode(error: unknown): string | null {
  let current = error;
  const visited = new Set<unknown>();
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current);
    const record = current as Record<string, unknown>;
    if (typeof record.code === 'string' && record.code.trim()) {
      return record.code.trim().toUpperCase();
    }
    if (typeof record.message === 'string') {
      const chromiumCode = record.message.match(CHROMIUM_CONNECT_ERROR_CODE_RE)?.[1];
      if (chromiumCode) return chromiumCode.toUpperCase();
    }
    current = record.cause;
  }
  return null;
}

function isTransientUpstreamConnectError(error: unknown): boolean {
  const code = getTransportErrorCode(error);
  return code !== null && TRANSIENT_UPSTREAM_CONNECT_ERROR_CODES.has(code);
}

async function retryTransientUpstreamRequest<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (!isTransientUpstreamConnectError(error)) throw error;
    console.warn(
      '[OpenClawTokenProxy] transient upstream connection failed; retrying once:',
      getTransportErrorCode(error),
    );
    return request();
  }
}

function isModelsProbeRequest(method: string | undefined, url: string | undefined): boolean {
  if (method !== 'GET') return false;
  const path = (url ?? '').split('?')[0].replace(/\/+$/, '');
  return path === '/v1/models' || path === '/models';
}

function buildModelsProbeBody(models: { modelId: string }[]): string {
  const data = models.map(model => ({
    id: model.modelId,
    object: 'model',
    created: 0,
    owned_by: 'lobsterai-server',
  }));
  return JSON.stringify({ object: 'list', data });
}

function writeModelsProbeResponse(res: http.ServerResponse): void {
  const models = serverModelsGetter?.() ?? [];
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(buildModelsProbeBody(models));
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  try {
    // Short-circuit OpenClaw's cron preflight `GET /v1/models` probe.
    // The LobsterAI server does not implement the OpenAI-compatible
    // `/api/proxy/v1/models` endpoint (model lists live at
    // `/api/models/available`), so forwarding this probe upstream hangs past
    // the preflight's 2.5s timeout and causes cron runs to be skipped.
    // Any HTTP response satisfies the preflight, so answer locally.
    if (isModelsProbeRequest(req.method, req.url)) {
      writeModelsProbeResponse(res);
      return;
    }
    const tokens = tokenGetter?.();
    const serverBaseUrl = serverBaseUrlGetter?.();

    if (!tokens?.accessToken || !serverBaseUrl) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No auth tokens available' }));
      return;
    }

    const body = await collectRequestBody(req);
    // [2026-11-16] 自测故障注入：mock-fault.json 名单里的模型本地构造错误响应，
    // 不转发上游（定时任务 Auto 兜底联调）。文件不存在 = 零开销放行。
    // 放在 preflight 探针之后、token 检查之前：mock 不需要真凭证，且能覆盖
    // 「凭证还没就绪」的窗口。模型名从请求 body 解析（chat/completions 的
    // model 字段）。
    if (tryMockFaultInjection(body, res)) {
      return;
    }
    const upstreamBody = shouldHydrateGeminiChatCompletionsBody(req.url)
      ? hydrateGeminiChatCompletionsBody(body)
      : body;

    // 检查是否配置了 NewAPI
    const newapiConfig = newapiConfigGetter?.();
    const isNewAPI = newapiConfig?.apiUrl && newapiConfig?.apiKey;

    let upstreamUrl: string;
    let apiKey: string;

    if (isNewAPI) {
      // NewAPI 模式: 直接使用 NewAPI 的 URL,不添加 /api/proxy 前缀
      upstreamUrl = `${newapiConfig.apiUrl}${req.url || '/'}`;
      apiKey = newapiConfig.apiKey;
      console.log('[OpenClawTokenProxy] Using NewAPI mode:', upstreamUrl);
    } else {
      // LobsterAI Server 模式: 添加 /api/proxy 前缀
      const upstreamPath = `/api/proxy${req.url || '/'}`;
      upstreamUrl = `${serverBaseUrl}${upstreamPath}`;
      apiKey = tokens.accessToken;
      console.log('[OpenClawTokenProxy] Using LobsterAI Server mode:', upstreamUrl);
    }

    const clientVersion = clientVersionGetter?.() ?? '';
    let requestBody = upstreamBody;
    // 记下即将发出去的请求体大小 —— 上游偶发返回**空 body 的 400**（2026-09-28
    // 09:32 / 12:54 / 13:18 同一个定时任务三次，见 pipeUpstreamErrorResponse），
    // 空 body 说明它是在解析/校验请求体这一层就拒了，和归类出来的「请求内容异常」
    // 无关。本地能拿到的线索只有体积这一条：实测那次上游花了 1154ms 才回 400，
    // 像是把 body 读完才拒的，几百 KB 的上下文撞上网关 body 上限正是这个形状。
    // 出事时拿这行和前面的 `[model-fetch] start` 对时间戳，就能判断是不是体积问题。
    if (Buffer.isBuffer(requestBody)) {
      // burst 归串：与上一次请求间隔超过阈值就认为换了一轮 turn
      //（语义与不精确处见 proxyRequestBurstState 的注释）。
      const nowMs = Date.now();
      const gapSincePrevMs = nowMs - proxyRequestBurstState.lastRequestAtMs;
      if (proxyRequestBurstState.requestIndex === 0 || gapSincePrevMs > PROXY_REQUEST_BURST_GAP_MS) {
        proxyRequestBurstState.requestIndex = 0;
        proxyRequestBurstState.cumulativeBytes = 0;
      }
      proxyRequestBurstState.requestIndex += 1;
      proxyRequestBurstState.cumulativeBytes += requestBody.length;
      proxyRequestBurstState.lastRequestAtMs = nowMs;

      const requestShape = summarizeProxyRequestBody(requestBody);
      console.log(
        `[OpenClawTokenProxy] forwarding upstream request body bytes=${requestBody.length} url=${upstreamUrl}`,
        // burstRequest 从 #1 起算。它 > 1 且 gapSincePrevMs 只有几十秒，就说明这是
        // 同一轮 turn 内的后续调用；再看 burstCumulativeBytes 与 toolMessages 的走势，
        // 就能认出「一轮抓一堆网页把上下文撑大」这种形状。
        `burstRequest=#${proxyRequestBurstState.requestIndex}`,
        `burstCumulativeBytes=${proxyRequestBurstState.cumulativeBytes}`,
        // -1 = 本串第一条（没有「上一次」可算间隔），不是异常值。
        `gapSincePrevMs=${proxyRequestBurstState.requestIndex === 1 ? -1 : gapSincePrevMs}`,
        `messages=${requestShape.messageCount}`,
        `toolMessages=${requestShape.toolMessageCount}`,
        `model=${requestShape.model}`,
      );
    }
    let result = await forwardRequestWithTransientRetry(
      upstreamUrl,
      req.method || 'POST',
      apiKey,
      requestBody,
      req.headers,
      clientVersion,
    );

    // 上游明确拒了（4xx）才落盘原文 —— 这份 body 还没被任何补救（thinking_budget
    // 钳制等）改过，是「我们到底发了什么」的唯一证据。见 getRequestDumpDir 注释。
    if (
      result.status >= 400
      && result.status < 500
      && req.method === 'POST'
      && Buffer.isBuffer(requestBody)
    ) {
      dumpUpstreamRejectedRequestBody(requestBody, upstreamUrl, result.status);
    }

    // 2026-11-12 现场（诊断包 e533d1f0，kimi-k2.6）：NewAPI 对流式请求连 400
    // 错误响应都套 text/event-stream 的 content-type —— isStream=true 让下面的
    // thinking_budget 修复分支整段跳过，400 原样透给引擎。错误体很小（实测
    // 215 字节，完整 JSON），先读干成 Buffer 再走同一套修复判定；读干失败就
    // 维持原样（交给后续透传），只对 status===400 生效，正常流响应不受影响。
    if (isNewAPI && result.status === 400 && result.isStream && !Buffer.isBuffer(result.body)) {
      result = await drainUpstreamErrorStreamBody(result);
    }

    if (isNewAPI && result.status === 400 && !result.isStream && Buffer.isBuffer(result.body)) {
      const firstErrorMessage = extractErrorMessageFromBody(result.body);
      const thinkingBudgetFixResult = fixThinkingBudgetConstraintInBuffer(requestBody, firstErrorMessage);
      // 2026-11-16 现场（报障包 56b96c77）：glm-5.3 上游硬性要求
      // max_completion_tokens ≤ 131072，引擎按 1M 上下文动态推的输出预算
      // 88 万+被 400 拒收，3 轮模型重试全是同一枪。与 kimi thinking_budget
      // 同一条 400 补救轨道：认出上游声明的合法区间 → 钳到上限 → 原样重发。
      // 两条修复按错误文案互斥（thinking_budget 那句必含 thinking_budget 字样，
      // 这句必含 Range 字样），先到先得，最多各重试一次。
      const maxCompletionTokensRangeFixResult = thinkingBudgetFixResult.changed
        ? { changed: false as const, body: requestBody, clampedTo: undefined }
        : fixMaxCompletionTokensRangeInBuffer(requestBody, firstErrorMessage);
      const appliedFix = thinkingBudgetFixResult.changed
        ? thinkingBudgetFixResult
        : maxCompletionTokensRangeFixResult;
      if (appliedFix.changed) {
        requestBody = appliedFix.body;
        result = await forwardRequestWithTransientRetry(
          upstreamUrl,
          req.method || 'POST',
          apiKey,
          requestBody,
          req.headers,
          clientVersion,
        );
        if (thinkingBudgetFixResult.changed) {
          console.info(
            '[OpenClawTokenProxy] Retried request after fixing thinking budget constraint'
            + ` (thinking_budget=${thinkingBudgetFixResult.adjustedThinkingBudget ?? 'unchanged'}`
            + `, max_completion_tokens=${thinkingBudgetFixResult.adjustedMaxCompletionTokens ?? 'unchanged'})`,
          );
        } else {
          console.info(
            '[OpenClawTokenProxy] Retried request after clamping max_completion_tokens'
            + ` from upstream range error (clampedTo=${maxCompletionTokensRangeFixResult.clampedTo ?? 'unknown'})`,
          );
        }
      }
    }

    // 只在 LobsterAI Server 模式下尝试刷新 token (NewAPI 使用固定 API Key)
    //
    // 401/403 走两段式补救，顺序别调换：
    //   ① 先用 tokenGetter 的最新 accessToken 原样重试一次 —— 廉价路径。同机多实例共用
    //      同一账号时，另一个实例可能刚换过凭证，本地这份还没更新（不透明 token，无法
    //      自查有效期），直接重试往往就好了。
    //   ② 仍然被拒才真正打 /api/auth/refresh，拿到新 token 再试。
    // ②之后仍无 accessToken 时，回给引擎的响应由 refreshResult 的定性决定：瞬态 → 503
    // （见 writeTemporaryAuthRefreshFailure），终态 → 落到下面 pipeResponse 把上游 403 原样透出。
    if (!isNewAPI && shouldRefreshLobsterAIToken(result.status) && tokenRefresher) {
      const latestAccessToken = tokenGetter?.()?.accessToken;
      if (latestAccessToken && latestAccessToken !== tokens.accessToken) {
        result = await forwardRequestWithTransientRetry(
          upstreamUrl,
          req.method || 'POST',
          latestAccessToken,
          requestBody,
          req.headers,
          clientVersion,
        );
        if (!shouldRefreshLobsterAIToken(result.status)) {
          pipeResponse(result, res);
          return;
        }
      }

      console.log(`[OpenClawTokenProxy] received ${result.status}, attempting token refresh`);
      const refreshResult = await tokenRefresher(AuthRefreshReason.OpenClawProxy);
      if (refreshResult.accessToken) {
        const retryResult = await forwardRequestWithTransientRetry(
          upstreamUrl,
          req.method || 'POST',
          refreshResult.accessToken,
          requestBody,
          req.headers,
          clientVersion,
        );
        pipeResponse(retryResult, res);
        return;
      }
      if (isTemporaryAuthRefreshFailure(refreshResult)) {
        writeTemporaryAuthRefreshFailure(res);
        return;
      }
    }

    pipeResponse(result, res);
  } catch (err) {
    console.error('[OpenClawTokenProxy] request handling error:', err);
    if (!res.headersSent) {
      const errorCode = getTransportErrorCode(err);
      const isTransient = isTransientUpstreamConnectError(err);
      res.writeHead(isTransient ? 503 : 502, {
        'Content-Type': 'application/json',
        ...(isTransient ? { 'Retry-After': '1' } : {}),
      });
      res.end(JSON.stringify({
        error: {
          // 码要**同时**进 message，不能只放 `code` 字段：引擎只把 message 抄进
          // 最终错误文本（`HTTP 502: <message>`），结构化的 `code` 它一个字节都不
          // 透传 —— 2026-10-19 客户机实测引擎日志只有
          // `rawError=502 Token proxy upstream error`，响应体里的 code 没露面。
          // 少了这一段，客户端 classifyErrorKey 就只剩 `502` 三个字符可判，
          // 本机断网照样被说成「服务端出现错误」。
          message: errorCode
            ? `Token proxy upstream error: ${errorCode}`
            : 'Token proxy upstream error',
          type: 'upstream_transport_error',
          ...(errorCode ? { code: errorCode } : {}),
          retryable: isTransient,
        },
      }));
    }
  }
}

type UpstreamResult = {
  status: number;
  headers: Record<string, string>;
  body: NodeJS.ReadableStream | Buffer;
  isStream: boolean;
};

type ParsedProxySSEPacket = {
  event: string;
  payload: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toOptionalRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function isGeminiModel(model: unknown): boolean {
  return typeof model === 'string' && model.toLowerCase().includes('gemini');
}

function shouldHydrateGeminiChatCompletionsBody(url?: string): boolean {
  const path = url?.split('?')[0] ?? '';
  return path.endsWith('/chat/completions');
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getGoogleThoughtSignatureFromExtraContent(extraContent: unknown): string | null {
  const extraContentObj = toOptionalRecord(extraContent);
  const googleObj = toOptionalRecord(extraContentObj?.google);
  return toNonEmptyString(googleObj?.thought_signature);
}

function getGeminiThoughtSignature(toolCallObj: Record<string, unknown>): string | null {
  const functionObj = toOptionalRecord(toolCallObj.function);
  return getGoogleThoughtSignatureFromExtraContent(toolCallObj.extra_content)
    ?? getGoogleThoughtSignatureFromExtraContent(functionObj?.extra_content)
    ?? toNonEmptyString(functionObj?.thought_signature);
}

function withGoogleThoughtSignature(extraContent: unknown, signature: string): Record<string, unknown> {
  const extraContentObj = toOptionalRecord(extraContent);
  const nextExtraContent = extraContentObj ? { ...extraContentObj } : {};
  const googleObj = toOptionalRecord(nextExtraContent.google);
  nextExtraContent.google = {
    ...(googleObj ?? {}),
    thought_signature: signature,
  };
  return nextExtraContent;
}

function ensureGeminiToolCallThoughtSignature(toolCallObj: Record<string, unknown>): boolean {
  const functionObj = toOptionalRecord(toolCallObj.function);
  const signature = getGeminiThoughtSignature(toolCallObj)
    ?? GEMINI_FALLBACK_THOUGHT_SIGNATURE;
  let changed = false;

  if (getGoogleThoughtSignatureFromExtraContent(toolCallObj.extra_content) !== signature) {
    toolCallObj.extra_content = withGoogleThoughtSignature(toolCallObj.extra_content, signature);
    changed = true;
  }

  if (functionObj) {
    if (getGoogleThoughtSignatureFromExtraContent(functionObj.extra_content) !== signature) {
      functionObj.extra_content = withGoogleThoughtSignature(functionObj.extra_content, signature);
      changed = true;
    }

    if (functionObj.thought_signature !== signature) {
      functionObj.thought_signature = signature;
      changed = true;
    }
  }

  return changed;
}

function hydrateGeminiToolCallThoughtSignatures(body: unknown): boolean {
  const bodyObj = toOptionalRecord(body);
  if (!bodyObj || !isGeminiModel(bodyObj.model)) {
    return false;
  }

  let changed = false;
  for (const message of toArray(bodyObj.messages)) {
    const messageObj = toOptionalRecord(message);
    if (!messageObj) {
      continue;
    }

    for (const toolCall of toArray(messageObj.tool_calls)) {
      const toolCallObj = toOptionalRecord(toolCall);
      if (!toolCallObj) {
        continue;
      }

      changed = ensureGeminiToolCallThoughtSignature(toolCallObj) || changed;
    }
  }

  return changed;
}

function hydrateGeminiChatCompletionsBody(body: Buffer): Buffer {
  if (body.length === 0) {
    return body;
  }

  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (!hydrateGeminiToolCallThoughtSignatures(parsed)) {
      return body;
    }
    return Buffer.from(JSON.stringify(parsed));
  } catch {
    return body;
  }
}

function extractErrorMessageFromBody(body: Buffer): string {
  if (body.length === 0) {
    return '';
  }

  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (isRecord(parsed)) {
      return getErrorMessage(parsed);
    }
  } catch {
    // ignore parse failures and fall back to raw body text
  }

  return body.toString('utf8');
}

/**
 * 把流式 400 错误响应读干成 Buffer，供 thinking_budget 修复分支统一处理。
 * 只用于错误响应（体积极小）；读干失败时原样返回，由后续管道透传兜底。
 */
async function drainUpstreamErrorStreamBody(result: UpstreamResult): Promise<UpstreamResult> {
  const chunks: Buffer[] = [];
  try {
    if (isNodeReadableStream(result.body)) {
      await new Promise<void>((resolve, reject) => {
        const stream = result.body as NodeJS.ReadableStream;
        stream.on('data', (chunk: Buffer | Uint8Array | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        stream.on('end', () => resolve());
        stream.on('error', reject);
      });
    } else {
      const reader = (result.body as unknown as ReadableStream<Uint8Array>).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
      }
    }
  } catch (err) {
    console.error('[OpenClawTokenProxy] failed to drain 400 stream body for thinking-budget fix', err);
    return result;
  }

  const body = Buffer.concat(chunks);
  if (body.length === 0) {
    return result;
  }

  return {
    status: result.status,
    headers: result.headers,
    body,
    isStream: false,
  };
}

function fixThinkingBudgetConstraintInBuffer(
  body: Buffer,
  errorMessage: string,
): { changed: boolean; body: Buffer; adjustedThinkingBudget?: number; adjustedMaxCompletionTokens?: number } {
  const normalized = errorMessage.toLowerCase();
  if (
    !normalized.includes('max_completion_tokens')
    || !normalized.includes('thinking_budget')
    || !normalized.includes('must be greater than')
  ) {
    return { changed: false, body };
  }

  if (body.length === 0) {
    return { changed: false, body };
  }

  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (!isRecord(parsed)) {
      return { changed: false, body };
    }

    const maxCompletionTokensRaw = parsed.max_completion_tokens;
    const maxTokensRaw = parsed.max_tokens;
    const thinkingBudgetRaw = parsed.thinking_budget;
    const maxCompletionTokens = typeof maxCompletionTokensRaw === 'number'
      ? maxCompletionTokensRaw
      : typeof maxTokensRaw === 'number'
        ? maxTokensRaw
        : null;
    const thinkingBudget = typeof thinkingBudgetRaw === 'number' ? thinkingBudgetRaw : null;

    if (
      maxCompletionTokens === null
      || !Number.isFinite(maxCompletionTokens)
    ) {
      return { changed: false, body };
    }

    const normalizedMaxCompletionTokens = Math.max(1, Math.floor(maxCompletionTokens));

    // 2026-11-12 现场（诊断包 e533d1f0，kimi-k2.6）：body 里根本没有
    // thinking_budget —— 32768 是 NewAPI 网关按 reasoning 档位替我们注入的，
    // 注入值反超 max_completion_tokens（16384）直接 400。缺失即显式注入
    // max - 1：网关尊重 body 里的显式值，带上后冲突即消；若网关哪天改成
    // 无条件覆盖，重试仍会 400，行为退化为透传（交给上层换模型兜底），不变差。
    if (
      thinkingBudget === null
      || !Number.isFinite(thinkingBudget)
    ) {
      if (normalizedMaxCompletionTokens > 1) {
        const injectedThinkingBudget = normalizedMaxCompletionTokens - 1;
        parsed.thinking_budget = injectedThinkingBudget;
        return {
          changed: true,
          body: Buffer.from(JSON.stringify(parsed)),
          adjustedThinkingBudget: injectedThinkingBudget,
        };
      }
      return { changed: false, body };
    }

    const normalizedThinkingBudget = Math.max(0, Math.floor(thinkingBudget));

    if (normalizedMaxCompletionTokens > normalizedThinkingBudget) {
      return { changed: false, body };
    }

    if (normalizedMaxCompletionTokens > 1) {
      const nextThinkingBudget = normalizedMaxCompletionTokens - 1;
      parsed.thinking_budget = nextThinkingBudget;
      return {
        changed: true,
        body: Buffer.from(JSON.stringify(parsed)),
        adjustedThinkingBudget: nextThinkingBudget,
      };
    }

    const nextMaxCompletionTokens = normalizedThinkingBudget + 1;
    parsed.max_completion_tokens = nextMaxCompletionTokens;
    if ('max_tokens' in parsed) {
      delete parsed.max_tokens;
    }
    return {
      changed: true,
      body: Buffer.from(JSON.stringify(parsed)),
      adjustedMaxCompletionTokens: nextMaxCompletionTokens,
    };
  } catch {
    return { changed: false, body };
  }
}

/**
 * 2026-11-16 现场（报障包 56b96c77，会话 56b96c77-e13a-4787-b213-ec9744e2153f，
 * 「查询我上周的考勤时长」）：glm-5.3 走测试 NewAPI 网关
 * （model-api-test.maas.com.cn）时，引擎对本地 proxy-like 端点会把输出上限
 * 动态钳到「上下文窗口 − 估算输入」（openai-completions-params.ts 的
 * remainingBudget 分支）——glm-5.3 声明 1M 窗口，长会话一轮推出
 * max_completion_tokens=888554；上游硬性要求该参数 ≤ 131072，回
 *   400 InternalError.Algo.InvalidParameter:
 *   Range of max_completion_tokens should be [1, 131072]
 * 引擎的 3 轮模型重试每次重算每次都超（值随错误消息入史递减：888554 → 882736
 * → 877485 → 872146），全是确定性 400，界面落成「请求内容异常」。
 *
 * 修法与 kimi thinking_budget（1112，e533d1f0）同一条补救轨道：认出上游报错里
 * 声明的合法区间（[min, max] 或 between A and B），把请求体的
 * max_completion_tokens（兼容 max_tokens 字段）钳到 max，原样重试一次。
 * - 上游将来放开上限 → 错误不再出现，本分支不触发，零影响；
 * - 钳后 thinking_budget 若反超新上限，一并压到 max − 1，避免下一枪
 *   「must be greater than thinking_budget」；
 * - 区间解析失败 / body 缺字段 / 当前值本就合规 → 原样透传，交给上层换模型兜底。
 */
function fixMaxCompletionTokensRangeInBuffer(
  body: Buffer,
  errorMessage: string,
): { changed: boolean; body: Buffer; clampedTo?: number } {
  const normalized = errorMessage.toLowerCase();
  if (!normalized.includes('max_completion_tokens')) {
    return { changed: false, body };
  }
  const bracketMatch = /max_completion_tokens[^\]]*\[\s*(\d+)\s*,\s*(\d+)\s*\]/i
    .exec(errorMessage);
  const betweenMatch = /max_completion_tokens.*between\s+(\d+)\s*(?:and|-)\s+(\d+)/i
    .exec(errorMessage);
  const match = bracketMatch ?? betweenMatch;
  if (!match) {
    return { changed: false, body };
  }
  const rangeMin = Math.max(1, Number(match[1]));
  const rangeMax = Math.max(rangeMin, Number(match[2]));

  if (body.length === 0) {
    return { changed: false, body };
  }

  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (!isRecord(parsed)) {
      return { changed: false, body };
    }

    const maxCompletionTokensRaw = parsed.max_completion_tokens;
    const maxTokensRaw = parsed.max_tokens;
    const currentMaxCompletionTokens = typeof maxCompletionTokensRaw === 'number'
      ? maxCompletionTokensRaw
      : typeof maxTokensRaw === 'number'
        ? maxTokensRaw
        : null;
    if (
      currentMaxCompletionTokens === null
      || !Number.isFinite(currentMaxCompletionTokens)
    ) {
      return { changed: false, body };
    }

    const normalizedCurrent = Math.max(1, Math.floor(currentMaxCompletionTokens));
    if (normalizedCurrent <= rangeMax) {
      return { changed: false, body };
    }

    const nextMaxCompletionTokens = Math.min(normalizedCurrent, rangeMax);
    parsed.max_completion_tokens = nextMaxCompletionTokens;
    if ('max_tokens' in parsed) {
      delete parsed.max_tokens;
    }
    // thinking_budget 反超钳后上限会在下一枪报「must be greater than
    // thinking_budget」；直接压到 max − 1，省一次 400 往返。
    const thinkingBudgetRaw = parsed.thinking_budget;
    if (
      typeof thinkingBudgetRaw === 'number'
      && Number.isFinite(thinkingBudgetRaw)
      && thinkingBudgetRaw >= nextMaxCompletionTokens
    ) {
      parsed.thinking_budget = Math.max(0, nextMaxCompletionTokens - 1);
    }
    return {
      changed: true,
      body: Buffer.from(JSON.stringify(parsed)),
      clampedTo: nextMaxCompletionTokens,
    };
  } catch {
    return { changed: false, body };
  }
}

function getErrorMessage(value: Record<string, unknown>): string {
  const nestedError = value.error;
  if (isRecord(nestedError) && typeof nestedError.message === 'string') {
    return nestedError.message;
  }
  if (typeof value.message === 'string') {
    return value.message;
  }
  return '';
}

function getErrorCode(value: Record<string, unknown>): string | number | undefined {
  const nestedError = value.error;
  if (
    isRecord(nestedError)
    && (typeof nestedError.code === 'string' || typeof nestedError.code === 'number')
  ) {
    return nestedError.code;
  }
  if (typeof value.code === 'string' || typeof value.code === 'number') {
    return value.code;
  }
  return undefined;
}

function parseProxySSEPacket(packet: string): ParsedProxySSEPacket {
  const lines = packet.split(/\r?\n/);
  const dataLines: string[] = [];
  let event = '';

  for (const line of lines) {
    if (line.startsWith('event:')) {
      event = line.slice(6).trimStart();
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  return {
    event,
    payload: dataLines.join('\n'),
  };
}

const ProxySSETerminalKind = {
  Done: 'done',
  FinishReason: 'finish_reason',
  MessageStop: 'message_stop',
  Error: 'error',
} as const;
type ProxySSETerminalKindValue =
  typeof ProxySSETerminalKind[keyof typeof ProxySSETerminalKind];

const PROXY_SSE_TERMINAL_KIND_PRIORITY: Record<ProxySSETerminalKindValue, number> = {
  [ProxySSETerminalKind.FinishReason]: 1,
  [ProxySSETerminalKind.MessageStop]: 2,
  [ProxySSETerminalKind.Done]: 3,
  [ProxySSETerminalKind.Error]: 4,
};

// Tracks SSE completion without logging individual chunks. Upstream connection
// resets can surface as a clean 'end' with no terminal packet, which downstream
// OpenClaw would otherwise treat as a completed turn.
type ProxySSEStreamScanState = {
  sawTerminalPacket: boolean;
  terminalKind: ProxySSETerminalKindValue | null;
  eventCount: number;
  startedAt: number;
  downstreamClosedAt: number | null;
  upstreamSettled: boolean;
};

function createProxySSEStreamScanState(now = Date.now()): ProxySSEStreamScanState {
  return {
    sawTerminalPacket: false,
    terminalKind: null,
    eventCount: 0,
    startedAt: now,
    downstreamClosedAt: null,
    upstreamSettled: false,
  };
}

function classifyTerminalProxySSEPacket(
  packet: ParsedProxySSEPacket,
): ProxySSETerminalKindValue | null {
  const { event, payload } = packet;
  if (!payload) {
    return null;
  }
  if (event === 'error') {
    return ProxySSETerminalKind.Error;
  }
  if (payload === '[DONE]') {
    return ProxySSETerminalKind.Done;
  }
  // Explicit upstream error payloads must pass through untouched so the client
  // receives the error details instead of a connection reset.
  if (event === 'message_stop') {
    return ProxySSETerminalKind.MessageStop;
  }

  try {
    const parsed = JSON.parse(payload) as unknown;
    if (!isRecord(parsed)) {
      return null;
    }
    if (parsed.type === 'error' || parsed.error != null) {
      return ProxySSETerminalKind.Error;
    }
    if (parsed.type === 'message_stop') {
      return ProxySSETerminalKind.MessageStop;
    }
    for (const choice of toArray(parsed.choices)) {
      if (isRecord(choice) && choice.finish_reason != null && choice.finish_reason !== '') {
        return ProxySSETerminalKind.FinishReason;
      }
    }
  } catch {
    return null;
  }

  return null;
}

function isTerminalProxySSEPacket(packet: ParsedProxySSEPacket): boolean {
  return classifyTerminalProxySSEPacket(packet) !== null;
}

function recordProxySSETerminalKind(
  scanState: ProxySSEStreamScanState,
  terminalKind: ProxySSETerminalKindValue,
): void {
  scanState.sawTerminalPacket = true;
  if (
    scanState.terminalKind === null
    || PROXY_SSE_TERMINAL_KIND_PRIORITY[terminalKind]
      > PROXY_SSE_TERMINAL_KIND_PRIORITY[scanState.terminalKind]
  ) {
    scanState.terminalKind = terminalKind;
  }
}

function findSSEPacketBoundary(buffer: string): { index: number; separatorLength: number } | null {
  const match = /\r?\n\r?\n/.exec(buffer);
  if (!match || typeof match.index !== 'number') {
    return null;
  }
  return {
    index: match.index,
    separatorLength: match[0].length,
  };
}

function extractQuotaErrorFromProxyErrorPayload(
  payload: string,
  event = '',
): Omit<OpenClawTokenProxyQuotaError, 'capturedAt'> | null {
  if (!payload || payload === '[DONE]') {
    return null;
  }

  try {
    const parsed = JSON.parse(payload) as unknown;
    if (!isRecord(parsed)) {
      return null;
    }

    const message = getErrorMessage(parsed);
    const code = getErrorCode(parsed);
    const isErrorPayload = event === 'error' || parsed.type === 'error' || parsed.error != null;
    const searchable = `${message} ${code ?? ''} ${payload}`;
    // ⚠️ 预扣费拒付必须**单独开一条门**，不能指望 isLobsterAIQuotaExhaustedError 兜住：
    // 它的宽判据认的是「余额/额度 + 不足」，而预扣费那段的措辞是
    // 「预扣费额度失败, 用户剩余额度: ¥0.04, 需要预扣费额度: ¥0.11」——「额度」后面
    // 跟的是「失败」和冒号，一个 pattern 都命中不了（2026-10-13 实测）。
    // 上游带 4020x 业务码时才会被窄判据接住，带不带码上游自己也不稳定，所以两条
    // 并集判定，缺一条就会有整类失败在 proxy 侧不留痕。
    const preDeductionShortOfBalance = isPreDeductionShortOfBalanceError(searchable);
    if (
      isErrorPayload
      && (isLobsterAIQuotaExhaustedError(searchable) || preDeductionShortOfBalance)
    ) {
      return {
        message: message || payload,
        ...(code !== undefined ? { code } : {}),
        ...(preDeductionShortOfBalance ? { preDeductionShortOfBalance: true } : {}),
      };
    }
  } catch {
    if (event === 'error') {
      const preDeductionShortOfBalance = isPreDeductionShortOfBalanceError(payload);
      if (isLobsterAIQuotaExhaustedError(payload) || preDeductionShortOfBalance) {
        return {
          message: payload,
          ...(preDeductionShortOfBalance ? { preDeductionShortOfBalance: true } : {}),
        };
      }
    }
  }

  return null;
}

function extractQuotaErrorFromProxySSEPacket(
  packet: string,
): Omit<OpenClawTokenProxyQuotaError, 'capturedAt'> | null {
  const parsed = parseProxySSEPacket(packet);
  return extractQuotaErrorFromProxyErrorPayload(parsed.payload, parsed.event);
}

function rememberQuotaError(error: Omit<OpenClawTokenProxyQuotaError, 'capturedAt'>, now = Date.now()): void {
  recentQuotaError = {
    ...error,
    capturedAt: now,
  };
}

/**
 * 记录一次「上游内容安全审核拒绝」的证据并返回规范化后的判词（供调用方写日志）。
 *
 * 输入侧与输出侧共用这一个槽位 —— 两侧形态完全不同，但语义是同一件事，对用户
 * 都是「这次被安全审核拦了」：
 *   - 输入侧：HTTP 400，正文带 `DataInspectionFailed`（scanProxyBodyForContentInspection）
 *   - 输出侧：**HTTP 200**，正文正常，唯一信号是 SSE 末包的
 *     `choices[].finish_reason === 'content_filter'`（recordContentFilterEvidenceIfAny）
 */
function rememberContentInspectionError(message: string, now = Date.now()): string {
  const normalized = message.replace(/\s+/g, ' ').trim().slice(0, UPSTREAM_ERROR_BODY_LOG_LIMIT);
  recentContentInspectionError = {
    message: normalized,
    capturedAt: now,
  };
  return normalized;
}

/**
 * 读 SSE 包里的「输出侧内容审核」判词。
 *
 * ⚠️ 这条**不违反** scanProxyBodyForContentInspection 那条「别在成功响应上扫审核」的
 * 纪律：那条纪律防的是**文本误判** —— 模型正经吐出的正文里出现「敏感内容」四个字
 * 不算被审核，所以正文扫描只许挂在非 2xx 那条路上。这里读的是**协议字段**
 * finish_reason，是上游对本次生成下的判词，不存在正文误判。
 *
 * 为什么必须由 proxy 取证（2026-10-21 生产实测，deptId 187 / glm-5.3）：引擎把这次
 * 失败降级成通用的 `LLM request failed.` 再抛给 app —— `Provider finish_reason:
 * content_filter` 只留在引擎自己的 stderr 与 transcript 里，app 侧一个字都收不到
 * （实测 6 次全部如此）。归类器只能照那句通用模板说「模型请求失败…可以点重试再发
 * 一次」，而重试必然被同样拦下：用户照做只会白等，一轮还白烧一个会话预算。
 * 取证后由 openclawRuntimeAdapter 的 resolveOpenClawRuntimeError 翻案成 ContentFiltered。
 */
function recordContentFilterEvidenceIfAny(parsed: ParsedProxySSEPacket, now = Date.now()): void {
  const { event, payload } = parsed;
  if (!payload || payload === '[DONE]' || event === 'error') {
    return;
  }
  try {
    const decoded = JSON.parse(payload) as unknown;
    if (!isRecord(decoded)) {
      return;
    }
    for (const choice of toArray(decoded.choices)) {
      if (isRecord(choice) && choice.finish_reason === 'content_filter') {
        rememberContentInspectionError('Provider finish_reason: content_filter', now);
        console.error(
          '[OpenClawTokenProxy] upstream finished on content_filter (output-side safety '
          + 'review); recording the evidence for error classification.',
        );
        return;
      }
    }
  } catch {
    // 非 JSON 的 SSE data（[DONE]、心跳等）不是审核信号。
  }
}

function inspectProxySSEPacket(
  packet: string,
  now: number,
  scanState?: ProxySSEStreamScanState,
): void {
  const parsed = parseProxySSEPacket(packet);
  const quotaError = extractQuotaErrorFromProxyErrorPayload(parsed.payload, parsed.event);
  if (quotaError) {
    rememberQuotaError(quotaError, now);
  }
  // 与 quota 平行的一条取证：上游在 200 响应里把这次生成判成内容审核拦截
  // （finish_reason=content_filter）。放在 scanState 判断之前 —— 这条证据跟
  // 「有没有在跟踪终态」无关，没传 scanState 的调用点也要能取到。
  recordContentFilterEvidenceIfAny(parsed, now);
  if (!scanState) {
    return;
  }

  if (parsed.event || parsed.payload) {
    scanState.eventCount += 1;
  }
  const terminalKind = classifyTerminalProxySSEPacket(parsed);
  if (terminalKind) {
    recordProxySSETerminalKind(scanState, terminalKind);
  }
}

function scanProxySSEBufferForQuotaError(
  buffer: string,
  now = Date.now(),
  scanState?: ProxySSEStreamScanState,
): string {
  let remaining = buffer;
  let boundary = findSSEPacketBoundary(remaining);

  while (boundary) {
    const packet = remaining.slice(0, boundary.index);
    remaining = remaining.slice(boundary.index + boundary.separatorLength);

    inspectProxySSEPacket(packet, now, scanState);

    boundary = findSSEPacketBoundary(remaining);
  }

  return remaining;
}

function flushProxySSEBufferForQuotaError(
  buffer: string,
  now = Date.now(),
  scanState?: ProxySSEStreamScanState,
): void {
  const remaining = scanProxySSEBufferForQuotaError(buffer, now, scanState);
  if (!remaining.trim()) {
    return;
  }
  inspectProxySSEPacket(remaining, now, scanState);
}

function scanProxyBodyForQuotaError(body: Buffer, now = Date.now()): void {
  const text = body.toString('utf8');
  const quotaError = extractQuotaErrorFromProxyErrorPayload(text);
  if (quotaError) {
    rememberQuotaError(quotaError, now);
  }
}

/**
 * 上游错误 body 里的内容安全审核判词 —— 与 scanProxyBodyForQuotaError 并列：
 * 同一个 body 上扫两件事，互不影响。
 *
 * ⚠️ 只在**非 2xx 透传**那条路上调用（pipeUpstreamErrorResponse 的两个分支）。
 * 不要挪到成功响应的扫描点上：只有上游拒了这次请求才叫「审核拒绝」，
 * 模型正常吐出的正文里出现「敏感内容」字样是另一回事。
 */
function scanProxyBodyForContentInspection(body: Buffer, now = Date.now()): void {
  const text = body.toString('utf8');
  if (!isUpstreamContentInspectionError(text)) {
    return;
  }
  const recorded = rememberContentInspectionError(text, now);
  console.error(
    '[OpenClawTokenProxy] upstream rejected the request on content inspection; '
    + `recording the evidence for error classification. body=${recorded}`,
  );
}

/**
 * 上游错误 body 里的「模型 endpoint 已关闭」判词 —— 与上面两条并列，同一个 body
 * 上扫三件事，互不影响。
 *
 * ⚠️ 与内容审核同理，只在**非 2xx 透传**那条路上调用。这里多一层理由：200 的
 * 正常响应体里可能就有用户自己贴的报错原文（「帮我看看这个 ClosedEndpoint 是什么
 * 意思」这种），扫成功响应会把用户的提问当成上游判词。
 */
function scanProxyBodyForEndpointClosed(body: Buffer, now = Date.now()): void {
  const text = body.toString('utf8');
  if (!isUpstreamEndpointClosedError(text)) {
    return;
  }
  const normalized = text.replace(/\s+/g, ' ').trim().slice(0, UPSTREAM_ERROR_BODY_LOG_LIMIT);
  recentEndpointClosedError = {
    message: normalized,
    capturedAt: now,
  };
  console.error(
    '[OpenClawTokenProxy] upstream closed the model endpoint; '
    + `recording the evidence for error classification. body=${normalized}`,
  );
}

async function forwardRequest(
  url: string,
  method: string,
  accessToken: string,
  body: Buffer,
  incomingHeaders: http.IncomingHttpHeaders,
  clientVersion: string,
): Promise<UpstreamResult> {
  const headers = buildUpstreamRequestHeaders(
    accessToken,
    incomingHeaders,
    clientVersion,
  );

  // 【2026-12-03】第一道：等响应头的上限。上游连响应头都不回时，net.fetch 的 await
  // 会永远挂起（现场形态）。
  //
  // ⚠️ 必须用「拿到响应头就撤掉」的手动定时器，**不能**写成
  // `signal: AbortSignal.timeout(N)`：那个信号按绝对时间触发，与流是否空闲无关。
  // net.fetch 在响应头到达时就 resolve，而 body 是之后才流式读取的 —— 信号若继续
  // 挂在请求上，一次总时长超过 N 的健康长回答会在读到一半时被掐断。所以定时器只在
  // 「发出请求 → 响应头到达」这一段存在，之后读流由第二道（空闲看门狗）负责，
  // 见 pipeStreamingResponseWithQuotaScan。
  const headersTimeoutController = new AbortController();
  const headersTimeoutTimer = setTimeout(() => {
    console.error(
      `[OpenClawTokenProxy] upstream timeout stage=headers waitedMs=${UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS}`
      + ` url=${url}`,
    );
    headersTimeoutController.abort(createUpstreamTimeoutError('headers'));
  }, UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS);
  let resp: Awaited<ReturnType<typeof net.fetch>>;
  try {
    resp = await net.fetch(url, {
      method,
      headers,
      body: body.length > 0 ? new Uint8Array(body) : undefined,
      signal: headersTimeoutController.signal,
    });
  } catch (error: unknown) {
    // 定时器触发时 abort(reason) 的 reason 就是原样抛出的那个 Error；Chromium 在某些
    // 路径上会把它包一层 AbortError，这里按信号是否已触发来认，不靠错误文案猜。
    if (headersTimeoutController.signal.aborted) {
      throw headersTimeoutController.signal.reason ?? createUpstreamTimeoutError('headers');
    }
    throw error;
  } finally {
    // 响应头到了（或请求失败）：这道超时的职责结束，绝不能让它约束后面的流式读取。
    clearTimeout(headersTimeoutTimer);
  }

  const contentType = resp.headers.get('content-type') || '';
  const isStream = contentType.includes('text/event-stream');

  const responseHeaders: Record<string, string> = {};
  resp.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });

  if (isStream && resp.body) {
    return {
      status: resp.status,
      headers: responseHeaders,
      body: resp.body as unknown as NodeJS.ReadableStream,
      isStream: true,
    };
  }

  const respBuffer = Buffer.from(await resp.arrayBuffer());
  return {
    status: resp.status,
    headers: responseHeaders,
    body: respBuffer,
    isStream: false,
  };
}

async function forwardRequestWithTransientRetry(
  url: string,
  method: string,
  accessToken: string,
  body: Buffer,
  incomingHeaders: http.IncomingHttpHeaders,
  clientVersion: string,
): Promise<UpstreamResult> {
  return retryTransientUpstreamRequest(() => forwardRequest(
    url,
    method,
    accessToken,
    body,
    incomingHeaders,
    clientVersion,
  ));
}

function buildUpstreamRequestHeaders(
  accessToken: string,
  incomingHeaders: http.IncomingHttpHeaders,
  clientVersion: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Authorization': `Bearer ${accessToken}`,
    'Content-Type': incomingHeaders['content-type'] || 'application/json',
    [LOBSTERAI_CLIENT_CAPABILITIES_HEADER]: KIMI_K3_AGENTIC_CAPABILITY,
    [LOBSTERAI_CLIENT_VERSION_HEADER]: clientVersion,
  };

  // Forward accept header for SSE streaming
  if (incomingHeaders.accept) {
    headers['Accept'] = incomingHeaders.accept;
  }

  return headers;
}

function pipeResponse(result: UpstreamResult, res: http.ServerResponse): void {
  res.writeHead(result.status, result.headers);

  // 上游报错时 body 是**错误正文**，不是 SSE 流 —— 必须走单独一条路，不能按
  // SSE 去扫终止包。原因与后果见 pipeUpstreamErrorResponse 的文件头注释。
  if (result.status >= 400) {
    pipeUpstreamErrorResponse(result, res);
    return;
  }

  if (result.isStream) {
    pipeStreamingResponseWithQuotaScan(result.body, res);
  } else if (Buffer.isBuffer(result.body)) {
    scanProxyBodyForQuotaError(result.body);
    res.end(result.body);
  } else {
    pipeWebReadableResponseWithQuotaScan(result.body as unknown as ReadableStream<Uint8Array>, res);
  }
}

/** logUpstreamErrorBody 最多记多少个字符（够看清上游的判词，又不至于灌爆日志）。 */
const UPSTREAM_ERROR_BODY_LOG_LIMIT = 2_000;

/**
 * 上游返回非 2xx（4xx/5xx）时的透传。
 *
 * 为什么不能按 SSE 处理：这类响应的 body 就是**上游的错误正文**。NewAPI 在流式
 * 接口上带着 `content-type: text/event-stream` 返回一段 JSON 错误是常见形态，
 * body 里根本没有 `[DONE]` / `finish_reason` 这类终止包。按 SSE 去扫必然判成
 *「流被截断」，接着 endProxyResponseAfterScan 里的 abortProxyResponse 会把响应
 * 掐断 —— 下游（引擎）读到的就是一个**没读完就被关闭**的响应，只能报出 fetch
 * 自己的错误消息：实测 `rawError=400 terminated`，`terminated` 是 undici 对
 *「响应未读完即被关闭」的说法，`400` 则是已经发出去的状态行。引擎据此归类成
 *「请求内容异常，请重新发送或新建对话后重试」—— 一句和真实原因毫无关系的话，
 * 用户重发当然没用（2026-09-28 用户实证：同一定时任务 09:32 / 12:54 / 13:18
 * 三连撞，全是这条）。
 *
 * 所以这里原样读完、原样结束，并把 body 摘要记进日志 —— 在此之前这段内容是被
 * **整个丢掉**的，日志里只剩一句 `upstream SSE outcome=unexpected_eof events=0`，
 * 谁也说不清上游到底报了什么。
 *
 * ⚠️ 别再让非 2xx 走 SSE 扫描/abort 那条路。这不是「顺手的清理」，它是把错误
 * 原因销毁掉的那一步：修掉它，引擎才能拿到上游原文、归类才能准。
 *
 * 配额错误仍然照扫：403 欠费就藏在这类错误 body 里（scanProxyBodyForQuotaError）。
 */
function pipeUpstreamErrorResponse(result: UpstreamResult, res: http.ServerResponse): void {
  if (Buffer.isBuffer(result.body)) {
    scanProxyBodyForQuotaError(result.body);
    scanProxyBodyForContentInspection(result.body);
    scanProxyBodyForEndpointClosed(result.body);
    logUpstreamErrorBody(result.status, result.body);
    res.end(result.body);
    return;
  }

  const chunks: Buffer[] = [];
  let settled = false;
  const settle = (): void => {
    if (settled) return;
    settled = true;
    const body = Buffer.concat(chunks);
    scanProxyBodyForQuotaError(body);
    scanProxyBodyForContentInspection(body);
    scanProxyBodyForEndpointClosed(body);
    logUpstreamErrorBody(result.status, body);
    if (!res.destroyed && !res.writableEnded) {
      res.end();
    }
  };

  if (isNodeReadableStream(result.body)) {
    result.body.on('data', (chunk: Buffer | Uint8Array | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buffer);
      writeProxyResponseChunk(res, buffer);
    });
    result.body.on('end', settle);
    result.body.on('error', (err) => {
      console.error('[OpenClawTokenProxy] upstream error-body read error', err);
      settle();
    });
    return;
  }

  const reader = (result.body as unknown as ReadableStream<Uint8Array>).getReader();
  const pump = (): void => {
    reader.read().then(({ done, value }) => {
      if (done) {
        settle();
        return;
      }
      const buffer = Buffer.from(value);
      chunks.push(buffer);
      writeProxyResponseChunk(res, buffer);
      pump();
    }).catch((err) => {
      console.error('[OpenClawTokenProxy] upstream error-body read error', err);
      settle();
    });
  };
  pump();
}

/**
 * 记录上游错误响应的正文摘要 —— 排查「上游为什么拒」的唯一线索。
 * 空白折叠成单空格，避免多行 JSON 把日志撑开。
 */
function logUpstreamErrorBody(status: number, body: Buffer): void {
  const text = body.toString('utf8').replace(/\s+/g, ' ').trim();
  const preview = text.length > UPSTREAM_ERROR_BODY_LOG_LIMIT
    ? `${text.slice(0, UPSTREAM_ERROR_BODY_LOG_LIMIT)}…`
    : text;
  console.error(
    `[OpenClawTokenProxy] upstream error response status=${status} bytes=${body.length} body=${preview || '(empty)'}`,
  );
}

function isNodeReadableStream(body: unknown): body is NodeJS.ReadableStream {
  return Boolean(
    body
    && typeof body === 'object'
    && typeof (body as NodeJS.ReadableStream).on === 'function',
  );
}

function pipeStreamingResponseWithQuotaScan(
  body: NodeJS.ReadableStream | Buffer,
  res: http.ServerResponse,
): void {
  if (Buffer.isBuffer(body)) {
    scanProxyBodyForQuotaError(body);
    res.end(body);
    return;
  }

  // SSE responses must end with a terminal packet ([DONE], finish_reason, or an
  // error payload). Anything else is a truncated stream and must not be
  // presented to the client as a cleanly completed response.
  const scanState = createProxySSEStreamScanState();
  // 【2026-12-03】流式响应的空闲看门狗（语义与取值见 createUpstreamStreamIdleWatchdog）。
  const idleWatchdog = createUpstreamStreamIdleWatchdog(res);

  if (isNodeReadableStream(body)) {
    pipeNodeReadableResponseWithQuotaScan(body, res, scanState, idleWatchdog);
    return;
  }

  pipeWebReadableResponseWithQuotaScan(
    body as unknown as ReadableStream<Uint8Array>,
    res,
    scanState,
    idleWatchdog,
  );
}

// Destroying the response mid-stream aborts the chunked encoding, so the
// client observes a network error instead of a clean end and can retry or
// surface the failure. res.destroy() must stay argument-less: passing an error
// would re-emit it on the response with no listener attached.
function abortProxyResponse(res: http.ServerResponse): void {
  if (res.destroyed) {
    return;
  }
  res.destroy();
}

function formatProxySSEOutcome(
  outcome: string,
  scanState: ProxySSEStreamScanState,
  now = Date.now(),
): string {
  const durationMs = Math.max(0, now - scanState.startedAt);
  const downstreamClosedAfterMs = scanState.downstreamClosedAt === null
    ? 'none'
    : Math.max(0, scanState.downstreamClosedAt - scanState.startedAt);
  return `[OpenClawTokenProxy] upstream SSE outcome=${outcome}`
    + ` terminal=${scanState.terminalKind ?? 'none'}`
    + ` events=${scanState.eventCount}`
    + ` durationMs=${durationMs}`
    + ` downstreamClosedAfterMs=${downstreamClosedAfterMs}`;
}

function observeProxyResponseClose(
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  if (!scanState) {
    return;
  }
  res.on('close', () => {
    if (!scanState.upstreamSettled && scanState.downstreamClosedAt === null) {
      scanState.downstreamClosedAt = Date.now();
    }
  });
}

function writeProxyResponseChunk(
  res: http.ServerResponse,
  chunk: Buffer | Uint8Array,
): void {
  if (!res.destroyed && !res.writableEnded) {
    res.write(chunk);
  }
}

function endProxyResponseAfterScan(
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  if (scanState) {
    scanState.upstreamSettled = true;
  }
  if (scanState && scanState.downstreamClosedAt !== null) {
    if (scanState.terminalKind === ProxySSETerminalKind.Error) {
      console.error(formatProxySSEOutcome('late_error_after_downstream_close', scanState));
    } else if (scanState.sawTerminalPacket) {
      // [2026-11-27] 上游跑完了（terminal 包都在），下游（引擎）却早已断开——
      // 这就是「断流吞内容」的现场指纹。记下时刻，供 adapter 的断流截断闸在
      // 秒级窗口内对号（见 recentProxyStreamTruncationAtMs 的注释）。
      recentProxyStreamTruncationAtMs = Date.now();
      console.warn(formatProxySSEOutcome('late_completion_after_downstream_close', scanState));
    } else {
      console.error(formatProxySSEOutcome('incomplete_end_after_downstream_close', scanState));
    }
    return;
  }
  if (scanState && !scanState.sawTerminalPacket) {
    console.error(formatProxySSEOutcome('unexpected_eof', scanState));
    abortProxyResponse(res);
    return;
  }
  if (!res.destroyed && !res.writableEnded) {
    res.end();
  }
}

function abortProxyResponseAfterReadError(
  res: http.ServerResponse,
  error: unknown,
  scanState?: ProxySSEStreamScanState,
): void {
  if (scanState) {
    scanState.upstreamSettled = true;
    const outcome = scanState.downstreamClosedAt === null
      ? 'transport_error'
      : 'transport_error_after_downstream_close';
    console.error(formatProxySSEOutcome(outcome, scanState), error);
  } else {
    console.error('[OpenClawTokenProxy] upstream stream read error', error);
  }
  abortProxyResponse(res);
}

/**
 * 【2026-12-03】第二道：流式响应的空闲看门狗。上游回了响应头之后若不再吐数据，
 * 读流循环里的下一次读取会永远挂起 —— 引擎与代理两边都没有记录（现场形态）。
 *
 * 语义是**空闲**而不是总时长：每读到一块数据就重置，所以再长的输出也不会被误杀，
 * 只兜「连续 UPSTREAM_STREAM_IDLE_TIMEOUT_MS 一个字节都没有」这一种形态。
 * 触发后销毁给下游的响应：引擎一侧看到的是连接被断开（与上游断流同一个表现），
 * 会按它既有的截断/传输错误处理，而不是继续干等。
 *
 * 返回的 touch() 在每次读到数据后调用；done() 在流结束/出错后调用以停表。
 */
function createUpstreamStreamIdleWatchdog(res: http.ServerResponse): { touch: () => void; done: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstChunkSeen = false;
  const arm = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      console.error(
        `[OpenClawTokenProxy] upstream timeout stage=stream-idle`
        + ` idleMs=${UPSTREAM_STREAM_IDLE_TIMEOUT_MS} firstChunkSeen=${firstChunkSeen}`
        + ` downstreamDestroyed=${res.destroyed}`,
      );
      abortProxyResponse(res);
    }, UPSTREAM_STREAM_IDLE_TIMEOUT_MS);
  };
  // 创建即启动：从「响应头到达」到「第一块数据」之间也算空闲（上游回了头却迟迟不吐
  // 首包，同样会挂住读流循环）。若只在 touch() 里 arm，这一段就是空的。
  arm();
  return {
    touch: () => {
      firstChunkSeen = true;
      arm();
    },
    done: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

/** 读流传入的两个读流函数共用的看门狗句柄。 */
type UpstreamIdleWatchdog = ReturnType<typeof createUpstreamStreamIdleWatchdog>;

function pipeNodeReadableResponseWithQuotaScan(
  stream: NodeJS.ReadableStream,
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
  idleWatchdog?: UpstreamIdleWatchdog,
): void {
  const decoder = new TextDecoder();
  let sseBuffer = '';

  observeProxyResponseClose(res, scanState);
  // 下游（引擎）先断开时看门狗也该停表，否则会在一个已关闭的响应上再打一行超时日志。
  res.on('close', () => idleWatchdog?.done());
  res.on('error', (err) => {
    console.debug('[OpenClawTokenProxy] response write error:', err);
  });

  stream.on('data', (chunk: Buffer | Uint8Array | string) => {
    idleWatchdog?.touch();
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    sseBuffer = scanProxySSEBufferForQuotaError(
      sseBuffer + decoder.decode(buffer, { stream: true }),
      Date.now(),
      scanState,
    );
    writeProxyResponseChunk(res, buffer);
  });

  stream.on('end', () => {
    idleWatchdog?.done();
    const tail = decoder.decode();
    flushProxySSEBufferForQuotaError(sseBuffer + tail, Date.now(), scanState);
    endProxyResponseAfterScan(res, scanState);
  });

  stream.on('error', (err) => {
    idleWatchdog?.done();
    flushProxySSEBufferForQuotaError(sseBuffer + decoder.decode(), Date.now(), scanState);
    abortProxyResponseAfterReadError(res, err, scanState);
  });
}

function pipeWebReadableResponseWithQuotaScan(
  webStream: ReadableStream<Uint8Array>,
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
  idleWatchdog?: UpstreamIdleWatchdog,
): void {
  const reader = webStream.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';

  observeProxyResponseClose(res, scanState);
  res.on('close', () => idleWatchdog?.done());
  res.on('error', (err) => {
    console.debug('[OpenClawTokenProxy] response write error:', err);
  });

  const pump = (): void => {
    reader.read().then(({ done, value }) => {
      if (done) {
        idleWatchdog?.done();
        const tail = decoder.decode();
        flushProxySSEBufferForQuotaError(sseBuffer + tail, Date.now(), scanState);
        endProxyResponseAfterScan(res, scanState);
        return;
      }

      idleWatchdog?.touch();
      sseBuffer = scanProxySSEBufferForQuotaError(
        sseBuffer + decoder.decode(value, { stream: true }),
        Date.now(),
        scanState,
      );
      writeProxyResponseChunk(res, value);
      pump();
    }).catch((err) => {
      idleWatchdog?.done();
      flushProxySSEBufferForQuotaError(sseBuffer + decoder.decode(), Date.now(), scanState);
      abortProxyResponseAfterReadError(res, err, scanState);
    });
  };

  pump();
}

export const __openClawTokenProxyTestUtils = {
  extractErrorMessageFromBody,
  extractQuotaErrorFromProxyErrorPayload,
  extractQuotaErrorFromProxySSEPacket,
  fixThinkingBudgetConstraintInBuffer,
  fixMaxCompletionTokensRangeInBuffer,
  hydrateGeminiChatCompletionsBody,
  hydrateGeminiToolCallThoughtSignatures,
  buildUpstreamRequestHeaders,
  scanProxySSEBufferForQuotaError,
  flushProxySSEBufferForQuotaError,
  rememberQuotaError,
  // [2026-12-03] 转发上游的两道超时（见 UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS 的注释）。
  // forwardRequest 直接测：net.fetch 在测试里是 vi.fn()，可以操纵它何时 resolve，
  // 配合假定时器验证「到点中止」与「响应头先到则撤表」。
  forwardRequest,
  createUpstreamStreamIdleWatchdog,
  UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS,
  UPSTREAM_STREAM_IDLE_TIMEOUT_MS,
  // 「endpoint 已被上游关闭」的取证入口 —— 生产调用点只有 pipeUpstreamErrorResponse
  // 的两个分支（非 2xx 才扫）。导出来是为了单测能直接喂 body、直接看槽位，
  // 不必搭一个真的 http.ServerResponse。
  scanProxyBodyForEndpointClosed,
  peekFreshOpenClawTokenProxyEndpointClosedError,
  // 同上，纯测试用的清场出口：这个槽位只读不消费，没有别的办法在两个用例之间
  // 把上一条证据抹掉（stopOpenClawTokenProxy 要先把 proxy 起起来才有意义）。
  clearRecentEndpointClosedErrorForTest: () => {
    recentEndpointClosedError = null;
  },
  // [2026-11-27] 断流证据槽的测试置位/清场：adapter 的断流截断闸测试需要把
  // 槽位置成「刚断流」；用例之间也要能清掉（槽位只读不消费）。
  setRecentProxyStreamTruncationForTest: (atMs: number | null) => {
    recentProxyStreamTruncationAtMs = atMs;
  },
  peekRecentProxyStreamTruncation,
  PROXY_STREAM_TRUNCATION_FRESHNESS_MS,
  // 过期窗口导出给测试对齐，免得断言里写死一个跟着常量漂移的数字。
  RECENT_QUOTA_ERROR_TTL_MS,
  ENDPOINT_CLOSED_FRESHNESS_MS,
  ProxySSETerminalKind,
  classifyTerminalProxySSEPacket,
  createProxySSEStreamScanState,
  isTerminalProxySSEPacket,
  parseProxySSEPacket,
  pipeNodeReadableResponseWithQuotaScan,
  pipeWebReadableResponseWithQuotaScan,
  pipeStreamingResponseWithQuotaScan,
  isTemporaryAuthRefreshFailure,
  shouldRefreshLobsterAIToken,
  isModelsProbeRequest,
  buildModelsProbeBody,
  getTransportErrorCode,
  isTransientUpstreamConnectError,
  retryTransientUpstreamRequest,
};
