# Command Dispatcher — 前端集成手册

> **v3.4** · 2026-09-18 · 前端专用 · 仅包含客户端实现所需内容

---

## 📖 阅读顺序

| 章节 | 必读 | 说明 |
|------|------|------|
| §1–§3 | ✅ | 协议契约、STOMP 订阅入口 |
| §4 | ✅ | 所有数据类型定义 |
| §5–§7 | ✅ | 三个 action handler 实现 |
| §8 | ✅ | 通用工具函数(验签、平台检测、沙箱、上报回执、幂等) |
| §9 | ✅ | 集成清单(自检) |
| §10 | ✅ | FAQ |
| §11 | ⚠️ 选读 | §11.1 密钥注入;§11.2–§11.5 是 **服务端/CI 维护者** 才需要看,前端可跳过 |

> **v3.4 重大变更**:
> 1. `CommandPayload.params` **不再下发给客户端**(加 `@JsonIgnore`),前端所有取值必须 `JSON.parse(paramsJson)`
> 2. `paramsJson` 由服务端直接透传管理端入参,**不走反序列化→再序列化**,保证验签一致性
> 3. `DispatchTimeoutScanner` **真正生效**:Dispatcher 下发时插 pending 行(success=null, status=SUCCESS),30 分钟超时自动归 TIMEOUT

---

## 一、概述

服务端通过现有 STOMP 通道(`/user/queue/notifications`)推送 `WebSocketMessage`。
客户端按 `type` 分发到本地 handler,执行后通过 HTTP 上报 `CommandReceipt` 回执。

**契约**:

```
服务端 ──STOMP──> 客户端 ──handler──> 执行 ──HTTP POST──> 服务端(回执)
```

---

## 二、三种指令

| action | 触发条件 | 客户端行为 |
|--------|---------|-----------|
| `REMEDIATION_SCRIPT` | 管理员下发修复脚本 | 沙箱执行脚本,上报回执 |
| `FORCE_EXIT` | 管理员强制退出 | 弹倒计时对话框 → 退登关进程 |
| `KICK_OFFLINE` | 管理员踢下线 | 清凭证 → 跳转登录页 |

---

## 三、STOMP 订阅

```js
stompClient.subscribe('/user/queue/notifications', (frame) => {
  const wsMsg = JSON.parse(frame.body);   // WebSocketMessage<T>

  if (wsMsg.type === 'REMEDIATION_SCRIPT') {
    handleRemediationScript(wsMsg.data);
  } else if (wsMsg.type === 'FORCE_EXIT') {
    handleForceExit(wsMsg.data);
  } else if (wsMsg.type === 'KICK_OFFLINE') {
    handleKickOffline(wsMsg.data);
  }
});
```

---

## 四、数据格式

### 4.1 `WebSocketMessage<T>`

```ts
interface WebSocketMessage<T = unknown> {
  type: 'REMEDIATION_SCRIPT' | 'FORCE_EXIT' | 'KICK_OFFLINE';
  data: CommandPayload;
}
```

### 4.2 `CommandPayload`

```ts
interface CommandPayload {
  commandId: string;     // UUID,用于幂等去重
  action: string;        // 同 wsMsg.type
  paramsJson: string;    // 服务端权威下发的 params JSON 字符串(v3.3+ 新增)。
                         // 验签直接用此字段,**所有取值用 JSON.parse(paramsJson) 解析**。
                         // 不要期待服务端同时下发强类型 `params` 字段(v3.4 起已 @JsonIgnore)。
  signature: string;     // HMAC-SHA256 hex,防伪造下发
  expiresAt: number;     // 过期时间戳(epoch ms),超时应丢弃
  issuedBy: string;      // 下发者标识
  mustAck: boolean;      // 是否要求上报回执
}
```

> **v3.4 关键变更**:`CommandPayload.params`(强类型对象)**已不再下发给客户端**。
> 后端加 `@JsonIgnore` 防止泄漏,前端**不要**依赖 `payload.params`,也**不要**写 `payload as any`。
> 所有字段取值走 `JSON.parse(paramsJson)`,从解析后的对象里读。
>
> 原因:服务端"反序列化→再序列化"无法 100% 保证一致性(字段顺序、转义、空值),客户端如果同时读 `params`
> 和 `paramsJson` 可能读到不一致值,且攻击者可能构造"篡改 params、保持签名"的伪 payload。

### 4.3 `RemediationScriptParams`

```ts
interface RemediationScriptParams {
  scriptId?: number;           // 服务端留档用,客户端原样回传即可,无需校验
  code: string;                // 脚本编码
  platform: 'windows' | 'mac' | 'all';
  fromVersion?: string;        // 最低版本(含),缺省=不限
  toVersion?: string;          // 最高版本(含),缺省=不限
  scriptBody: string;          // 脚本内容
  scriptBodySignature: string; // 脚本内容签名(防篡改),直接读此字段对比,无需额外 API
  timeoutSec: number;          // 超时秒数 [5, 600]
}
```

### 4.4 `ForceExitParams`

```ts
interface ForceExitParams {
  delaySec: number;       // 倒计时秒数 [5, 60]
  userMessage?: string;   // 弹窗文案
  requireAck?: boolean;   // 已废弃 —— 以 CommandPayload.mustAck 为准
}
```

### 4.5 `KickOfflineParams`

```ts
interface KickOfflineParams {
  reason: 'NEW_DEVICE_LOGIN' | 'ADMIN_ACTION' | 'LICENSE_EXPIRED' | 'COMPLIANCE_VIOLATION';
  userMessage?: string;
}
```

### 4.6 `CommandReceipt`(回执)

```ts
interface CommandReceipt {
  dispatchId: string;          // 必填 = payload.commandId
  action: string;              // 必填
  scriptCode?: string;         // 仅 REMEDIATION_SCRIPT 填
  uuid?: string;               // 设备 UUID
  clientVersion?: string;      // 当前客户端版本
  platform?: string;           // 'windows' | 'mac' | 'linux' | 'unknown'
  tenantId?: string;           // 当前用户所属租户
  userId?: string;             // 当前用户 ID
  success: boolean;            // 必填
  exitCode?: number;           // 脚本进程退出码
  costMs?: number;             // 执行耗时(ms)
  stdout?: string;             // 截断到 4096 字符
  stderr?: string;             // 截断到 4096 字符
  errorMessage?: string;       // 失败原因,成功时为 null,≤ 512 字符
}
```

> **v3.3 数据格式变更**:`CommandPayload` 新增 `paramsJson` 字段(见 §4.2)。客户端**直接取
> `payload.paramsJson` 验签**,不再需要自行拼 JSON 字符串。序列化兼容性风险已转移给服务端。

---

## 五、REMEDIATION_SCRIPT handler

> **⚠️ 检查顺序铁律**:过期校验 → **签名校验** → 平台/版本匹配 → 脚本内容签名校验 → 沙箱执行。
> 验签在最前面,目的是**在解析任何 params 字段之前先排除伪造指令**(攻击者拿到真实 payload
> 才能构造有效签名,先验签可以防止恶意 params 字段被提前解析导致注入风险)。
>
> **报表口径说明**:平台/版本不匹配上报 UNDELIVERED(`success:null`),是前端主动送的,
> 不走"过期/验签/脚本签名"那条失败链;两者泾渭分明,互不干扰。

```ts
async function handleRemediationScript(payload: CommandPayload) {
  // v3.4:params 不再下发,统一从 paramsJson 解析强类型对象
  const params = JSON.parse(payload.paramsJson) as RemediationScriptParams;

  // 环境信息(跨运行时统一,来自 §8.5 detectPlatform + getAppVersion)
  const clientPlatform = detectPlatform();   // 'windows' | 'mac' | 'linux' | 'unknown'
  const clientVersion = getAppVersion();    // e.g. '3.2.1'

  // 1. 过期校验(±60s 时钟容忍,见 FAQ Q8)
  if (Date.now() > payload.expiresAt + 60_000) {
    reportReceipt(payload, { success: false, errorMessage: 'EXPIRED' });
    return;
  }

  // 2. 签名校验(链路签名)—— 输入 6 段,详见 §8.1
  if (!verifySignature(payload)) {
    reportReceipt(payload, { success: false, errorMessage: 'BAD_SIGNATURE' });
    return;
  }

  // 3. 平台匹配(不匹配→上报 UNDELIVERED)
  if (!matchesPlatform(params.platform, clientPlatform)) {
    reportReceipt(payload, {
      success: null,
      errorMessage: `PLATFORM_MISMATCH: client=${clientPlatform}, required=${params.platform}`,
    });
    return;
  }

  // 4. 版本匹配(不匹配→上报 UNDELIVERED)
  if (!matchesVersionRange(params.fromVersion, params.toVersion, clientVersion)) {
    reportReceipt(payload, {
      success: null,
      errorMessage: `VERSION_MISMATCH: client=${clientVersion}, range=${params.fromVersion}~${params.toVersion}`,
    });
    return;
  }

  // 5. 脚本内容签名校验(防 DB 文本被改)
  if (!verifyScriptBodySignature(params)) {
    reportReceipt(payload, { success: false, errorMessage: 'BAD_SCRIPT_SIGNATURE' });
    return;
  }

  // 6. 沙箱执行
  const start = Date.now();
  let exitCode = -1;
  let stdout = '';
  let stderr = '';
  try {
    const result = await runInSandbox(params.scriptBody, {
      timeoutMs: params.timeoutSec * 1000,
    });
    exitCode = result.exitCode;
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (e: any) {
    stderr = e.message ?? String(e);
  }

  // 7. 上报回执
  reportReceipt(payload, {
    success: exitCode === 0,
    exitCode,
    stdout: truncate(stdout, 4096),
    stderr: truncate(stderr, 4096),
    costMs: Date.now() - start,
  });
}
```

---

## 六、FORCE_EXIT handler

```ts
async function handleForceExit(payload: CommandPayload) {
  // v3.4:params 不再下发,统一从 paramsJson 解析强类型对象
  const params = JSON.parse(payload.paramsJson) as ForceExitParams;

  if (Date.now() > payload.expiresAt + 60_000) {
    reportReceipt(payload, { success: false, errorMessage: 'EXPIRED' });
    return;
  }

  if (!verifySignature(payload)) {
    reportReceipt(payload, { success: false, errorMessage: 'BAD_SIGNATURE' });
    return;
  }

  const { delaySec = 30, userMessage = '管理员已强制您退出登录' } = params;

  // 幂等去重
  if (localStorage.getItem(`force_exit_${payload.commandId}`)) return;
  localStorage.setItem(`force_exit_${payload.commandId}`, '1');

  // 弹倒计时对话框
  const canClose = await showForceExitDialog({ message: userMessage, delaySec });

  // 正常退出路径:只报一笔 success:true。USER_FORCED 由服务端超时兜底,客户端不必补报。
  try {
    await logout();
  } catch (e) {
    console.error('[CMD] logout 失败', e);
  }

  reportReceipt(payload, { success: true });
  process.exit(0); // Electron: app.quit()
}

function showForceExitDialog(opts: { message: string; delaySec: number }): Promise<void> {
  return new Promise((resolve) => {
    const dialog = createModalDialog({
      title: '⚠️ 强制下线通知',
      message: opts.message,
      countdown: opts.delaySec,
      buttons: [{ label: '立即退出', primary: true }],
    });

    let remaining = opts.delaySec;
    const timer = setInterval(() => {
      remaining--;
      dialog.updateCountdown(remaining);
      if (remaining <= 0) {
        clearInterval(timer);
        resolve();
      }
    }, 1000);

    dialog.onButtonClick(() => {
      clearInterval(timer);
      resolve();
    });
  });
}

async function logout(): Promise<void> {
  await fetch(`${BASE_URL}/api/auth/logout`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${getToken()}` },
  });
  clearLocalCredentials();
}
```

---

## 七、KICK_OFFLINE handler

```ts
async function handleKickOffline(payload: CommandPayload) {
  // v3.4:params 不再下发,统一从 paramsJson 解析强类型对象
  const params = JSON.parse(payload.paramsJson) as KickOfflineParams;

  if (Date.now() > payload.expiresAt + 60_000) {
    reportReceipt(payload, { success: false, errorMessage: 'EXPIRED' });
    return;
  }

  if (!verifySignature(payload)) {
    reportReceipt(payload, { success: false, errorMessage: 'BAD_SIGNATURE' });
    return;
  }

  // 幂等去重
  if (sessionStorage.getItem(`kick_offline_${payload.commandId}`)) return;
  sessionStorage.setItem(`kick_offline_${payload.commandId}`, '1');

  clearLocalCredentials();

  const reasonMap = {
    NEW_DEVICE_LOGIN:     { msg: '您的账号在新设备登录,如非本人操作请联系管理员', url: '/login?reason=NEW_DEVICE_LOGIN' },
    ADMIN_ACTION:         { msg: '管理员已将您下线', url: '/login?reason=ADMIN_ACTION' },
    LICENSE_EXPIRED:      { msg: '您的授权已过期,请续费后重新登录', url: '/renew?expired=1' },
    COMPLIANCE_VIOLATION: { msg: '您的账号涉嫌违规操作,已暂时封禁', url: '/login?reason=COMPLIANCE_VIOLATION' },
  };

  const { reason, userMessage } = params;
  const info = reasonMap[reason] ?? { msg: userMessage || '您已被下线,请重新登录', url: '/login' };

  showToast(info.msg, 'warning');

  setTimeout(() => { window.location.href = info.url; }, 2000);

  reportReceipt(payload, { success: true });
}

function clearLocalCredentials(): void {
  localStorage.removeItem('access_token');
  localStorage.removeItem('refresh_token');
  localStorage.removeItem('sessionId');
  sessionStorage.clear();
  document.cookie.split(';').forEach(cookie => {
    const [name] = cookie.split('=');
    document.cookie = `${name.trim()}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });
}
```

---

## 八、通用工具函数

### 8.1 链路签名校验(HMAC-SHA256)

> ⚠️ 签名输入共 **6 段**,全部来自 `CommandPayload` 顶层,缺一不可:
> `action + ":" + commandId + ":" + paramsJson + ":" + expiresAt + ":" + issuedBy + ":" + mustAck`
>
> **v3.3 关键**:`paramsJson` 字段由服务端在 `CommandPayload` 中**权威下发**,客户端**直接取
> `payload.paramsJson`**,不要自行拼 JSON / 不要 stableStringify / 不要 `JSON.stringify(payload.params)`。
> 序列化策略的兼容性风险已移交给服务端,客户端零责任。
>
> ⚠️ `SECRET` 来源见 §11.1 `getCommandSecret()`(由 `obfuscate_key.js` 生成的白盒混淆代码导出)。

#### 8.1.1 浏览器 / Web Crypto API(推荐,Electron 渲染进程/纯 Web 用这个)

```ts
// 浏览器全局 crypto.subtle,Node 18+ 也支持
async function verifySignature(payload: CommandPayload<any>): Promise<boolean> {
  if (!payload.paramsJson || !payload.signature) return false;
  const input =
    `${payload.action}:${payload.commandId}:${payload.paramsJson}` +
    `:${payload.expiresAt}:${payload.issuedBy}:${payload.mustAck}`;

  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(getCommandSecret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', keyMaterial, enc.encode(input));
  const expected = Array.from(new Uint8Array(sig))
    .map(b => b.toString(16).padStart(2, '0')).join('');
  return constantTimeEqual(expected, payload.signature);
}

// 调用方:
wsMsg.subscribe(async payload => {
  if (!await verifySignature(payload)) {
    console.error('[Command] 验签失败,丢弃指令', payload.commandId);
    return;
  }
  // ... 分发到 handler
});
```

#### 8.1.2 Node.js / Electron 主进程(`node:crypto` 同步版)

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function verifySignature(payload: CommandPayload<any>): boolean {
  if (!payload.paramsJson || !payload.signature) return false;
  const input =
    `${payload.action}:${payload.commandId}:${payload.paramsJson}` +
    `:${payload.expiresAt}:${payload.issuedBy}:${payload.mustAck}`;
  const expected = createHmac('sha256', getCommandSecret())
    .update(input).digest('hex');
  return constantTimeEqual(expected, payload.signature);
}
```

> 💡 **怎么选**:
> - **浏览器 / Electron 渲染进程 / Web Worker** → 用 §8.1.1(异步,Web Crypto API 全局可用)
> - **Electron 主进程 / Node 工具脚本 / 测试代码** → 用 §8.1.2(同步,Node 原生模块)
> - 两者签名结果**完全一致**(HMAC-SHA256 标准化,跨运行时 byte-for-byte 相同)
> - 打包注意:Webpack 5+ 默认不 polyfill `node:crypto`,如果选 §8.1.2 而目标环境是浏览器,需要在 `webpack.config.js` 加 `resolve.fallback: { crypto: false }`(强制走 Web Crypto)或显式 polyfill。

#### 客户端必须遵守的 3 条铁律

1. **必须直接用 `payload.paramsJson`**,不要 `JSON.stringify(payload.params)`、不要 `stableStringify`、不要 `Object.keys(o).sort()`。
2. **`payload.paramsJson` 缺失时一律丢弃**(服务端下发时一定带,缺失 = 中间人篡改或协议降级)。
3. **验签在 `expiresAt` 之前 + 时钟容忍 ±60s**(见 §10 Q8)。

### 8.2 脚本内容签名校验

> 输入共 **6 段**,全部来自 `RemediationScriptParams`:
> `code + ":" + platform + ":" + timeoutSec + ":" + fromVersion + ":" + toVersion + ":" + scriptBody`
> 服务端 HMAC 前会额外拼前缀 `script:`,客户端要保持一致。
> 对比基准:直接读 `params.scriptBodySignature`(服务端下发时写入,无需额外 API)。

#### 8.2.1 浏览器 / Web Crypto API

```ts
async function verifyScriptBodySignature(params: RemediationScriptParams): Promise<boolean> {
  if (!params.scriptBodySignature) return false;
  const input =
    `${params.code}:${params.platform}:${params.timeoutSec}` +
    `:${params.fromVersion ?? ''}:${params.toVersion ?? ''}:${params.scriptBody}`;

  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(getCommandSecret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', keyMaterial, enc.encode('script:' + input));
  const expected = Array.from(new Uint8Array(sig))
    .map(b => b.toString(16).padStart(2, '0')).join('');
  return constantTimeEqual(expected, params.scriptBodySignature);
}
```

#### 8.2.2 Node.js / Electron 主进程

```ts
function verifyScriptBodySignature(params: RemediationScriptParams): boolean {
  const input =
    `${params.code}:${params.platform}:${params.timeoutSec}` +
    `:${params.fromVersion ?? ''}:${params.toVersion ?? ''}:${params.scriptBody}`;
  const expected = createHmac('sha256', getCommandSecret())
    .update('script:' + input).digest('hex');
  return constantTimeEqual(expected, params.scriptBodySignature);
}
```

### 8.3 常数时间比较(防时序攻击)

```ts
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
```

### 8.4 沙箱执行脚本

> ⚠️ **本节仅适用于 Electron 主进程 / Node 工具脚本**。浏览器渲染进程无文件系统访问权,
> 沙箱脚本必须在主进程执行(Electron 通过 IPC 转发)。

```ts
import { spawn } from 'node:child_process';

function runInSandbox(scriptBody: string, opts: { timeoutMs: number }): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    const child = isWin
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', scriptBody], {
          timeout: opts.timeoutMs,
          windowsHide: true,
        })
      : spawn('bash', ['-c', scriptBody], { timeout: opts.timeoutMs });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('close', (code, signal) => {
      resolve({ exitCode: code ?? -1, stdout, stderr });
    });

    child.on('error', (err) => reject(err));

    setTimeout(() => {
      child.kill();
      reject(new Error(`TIMEOUT_${opts.timeoutMs}ms`));
    }, opts.timeoutMs);
  });
}
```

> ⚠️ **必须用子进程隔离,绝不能用 eval/Function 执行 scriptBody**。

### 8.5 上报回执

```ts
async function reportReceipt(
  payload: CommandPayload<any>,
  extra: Partial<CommandReceipt>,
): Promise<void> {
  const body: CommandReceipt = {
    dispatchId: payload.commandId,
    action: payload.action,
    uuid: getDeviceUuid(),
    clientVersion: getClientVersion(),
    // 平台:浏览器/Electron 渲染进程 navigator.userAgentData?.platform 或 ua-parser;
    //      Electron 主进程 process.platform;Node 工具脚本 os.platform()
    //      统一归一为 'windows' | 'mac' | 'linux' | 'unknown'
    platform: detectPlatform(),
    tenantId: getCurrentTenantId(),
    userId: getCurrentUserId(),
    success: extra.success ?? false,
    exitCode: extra.exitCode,
    stdout: extra.stdout,
    stderr: extra.stderr,
    errorMessage: extra.errorMessage,
    costMs: extra.costMs ?? 0,
  };

  try {
    await fetch(`${BASE_URL}/api/command/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    console.error('[CMD] 上报回执失败', e);
  }
}

// 跨运行时平台检测:
function detectPlatform(): 'windows' | 'mac' | 'linux' | 'unknown' {
  // 浏览器:优先 navigator.userAgentData(Hint API,Chromium 系),回退到 userAgent 正则
  if (typeof navigator !== 'undefined') {
    const uaData = (navigator as any).userAgentData;
    if (uaData?.platform) {
      const p = String(uaData.platform).toLowerCase();
      if (p.includes('win')) return 'windows';
      if (p.includes('mac')) return 'mac';
      if (p.includes('linux')) return 'linux';
    }
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes('windows')) return 'windows';
    if (ua.includes('mac os')) return 'mac';
    if (ua.includes('linux')) return 'linux';
    return 'unknown';
  }
  // Node/Electron 主进程
  try {
    const proc = require('node:process');
    const p = proc.platform;
    if (p === 'win32') return 'windows';
    if (p === 'darwin') return 'mac';
    if (p === 'linux') return 'linux';
    return 'unknown';
  } catch { return 'unknown'; }
}
```

> ⚠️ 上报路径是 `POST /api/command/report`(不需要 Authorization header)。
> ⚠️ `platform` 字段**必须**严格等于 `windows` / `mac` / `linux` / `unknown` 之一,服务端按这个匹配 `remediation_script` 表的 platform 列(`'all'` = 任意平台)。

### 8.6 幂等去重

```ts
const processedIds = new Set<string>();

function isProcessed(commandId: string): boolean {
  if (processedIds.has(commandId)) return true;
  processedIds.add(commandId);
  if (processedIds.size > 1000) {
    const first = processedIds.values().next().value;
    processedIds.delete(first);
  }
  return false;
}
```

---

## 九、集成清单

前端实现本清单全部项后即可接入:

- [ ] STOMP 订阅 `/user/queue/notifications`,解析 `wsMsg.type` 分发
- [ ] 实现 `verifySignature()` (链路签名,HMAC-SHA256,6 段输入:**直接用 `payload.paramsJson`** —— v3.3 起服务端下发)
- [ ] ~~实现 `stableStringify()` (JSON 字段字典序排序)~~ —— **v3.3 已废弃,服务端下发 paramsJson 字段,客户端零序列化责任**
- [ ] 实现 `constantTimeEqual()` (防时序攻击)
- [ ] `REMEDIATION_SCRIPT`: 过期校验(**+60s 容忍**)→ 签名校验 → 平台/版本匹配 → 脚本内容签名校验 → 沙箱执行 → 上报回执;平台/版本不匹配上报 UNDELIVERED(`success:null`),详见 §5
- [ ] `FORCE_EXIT`: 过期校验 + 签名校验 + 幂等去重 + 倒计时弹窗 + logout + 杀进程 + 只报一笔 `success:true`(超时由服务端 `DispatchTimeoutScanner` 兜底,客户端不补报)
- [ ] `KICK_OFFLINE`: 过期校验 + 签名校验 + 幂等去重 + 清凭证 + reason 路由跳转 + 上报回执
- [ ] **SECRET 不走下发接口,改用客户端白盒混淆**(密钥拆段拼接,散在代码里) — 见 §11.1
- [ ] 所有 handler 内 `reportReceipt()` 在失败时也必须调用

---

## 十、FAQ

**Q1:FORCE_EXIT 倒计时期间用户强制关客户端怎么办?**
A:**不需要补报**。客户端只报正常退出的那一笔 `success:true`。服务端靠 `DispatchTimeoutScanner`
(阈值默认 30 分钟)兜底:若未收到回执,自动回填 `status=TIMEOUT`。

> ⚠️ `errorMessage='USER_FORCED'` 是 Phase 2 补报逻辑(用户主动关闭弹窗才算)。Phase 1
> 当前方案:不管用户怎么退出,只报 `success:true`,超时归 TIMEOUT 由服务端处理。
> ✅ **v3.4 已实现**:Dispatcher 下发时在 `remediation_report` 插 pending 行(success=null, status=SUCCESS)，
> DispatchTimeoutScanner 扫描超时行并回填 TIMEOUT。
>
> ⚠️ **mustAck=false 的例外**:`payload.mustAck=false` 时,Dispatcher **不会**插 pending 行,
> scanner 也不会扫到。这种命令协议层不要求客户端上报回执,服务端不统计超时。

**Q2:回执上报失败怎么办?**
A:本地重试 3 次,失败则丢弃。不影响业务,但服务端审计会缺一笔。

**Q3:KICK_OFFLINE 的 reason 可以扩展吗?**
A:服务端当前硬编码 4 种,前端 switch/case 的映射表需同步维护。

**Q4:SECRET 怎么安全存?**
A:**不要硬编码,也不要走接口下发**。用白盒混淆:
- 密钥拆成 N 段(5 段以上),运行时拼接还原
- 片段和索引分开存放,攻击者拿到代码也无法直接拼出完整密钥
- 用 `scripts/obfuscate_key.js` 生成混淆代码(见 §11.1)
- 生产换密钥时重新生成混淆代码,客户端发版替换

**Q5:上报回执的路径是什么?**
A:`POST /api/command/report`,**不需要 Authorization** header。

**Q6:收到不认识的消息 type 怎么办?**
A:静默忽略,不要报错或崩溃,方便后续新增 action。

**Q7:`/api/command/report` 不带 Authorization,不会被人伪造回执吗?**
A:存在风险面,但当前依赖"commandId 是服务端 UUID,客户端无法枚举"防伪造;
客户端必须收到真实 payload 才能上报对应 commandId。Phase 2 可改为:下发时携带一次性回执凭证,
客户端上报时一并带服务端可校验的 HMAC。当前 Phase 1 可接受此风险。

**Q8:`expiresAt` 校验要不要时钟容忍?**
A:**要**。客户端本地与服务端最多 ±60 秒偏差。过期判断改为
`if (Date.now() > payload.expiresAt + 60_000)`,不是"严格等于"。

**Q9:连续收到同一条 dispatch(服务端重投、跨节点桥接)怎么办?**
A:用 `commandId` 做幂等去重(`§8.6`),重复收到直接 return,**不要重复上报回执**——服务端按 dispatchId 幂等,重复上报会被覆盖合并。

**Q10:报表口径有几个?客户端怎么上报?**
A:四种,服务端按 `errorMessage` 前缀自动归类,客户端不用算 status,只决定要不要上报:

| status | success | errorMessage 前缀 | 触发场景 | 谁上报 |
|--------|---------|------------------|---------|--------|
| SUCCESS | true | 无 | 客户端上报 success=true | 客户端 |
| FAILED | false | 任意业务文案(非下面前缀) | 客户端上报 success=false | 客户端 |
| TIMEOUT | null | `"TIMEOUT: ..."` | 服务端 30 分钟定时任务回填 | 服务端 |
| UNDELIVERED | null | `PLATFORM_MISMATCH` / `VERSION_MISMATCH` | 客户端主动上报"平台/版本不匹配",不静默 return | 客户端 |

**关键约束**:
1. UNDELIVERED 时 `success` 必须显式传 `null`,**不能传 `false`**(否则会被归为 FAILED)。
2. UNDELIVERED 的客户端上报在 `§5`(REMEDIATION_SCRIPT handler 步骤 3/4)。
3. TIMEOUT 由服务端定时任务 `DispatchTimeoutScanner` 回填,客户端不需要做。

**Q11:密钥(SECRET)在客户端怎么注入?**
A:**不走下发接口,不硬编码明文**。三种注入路径:

| 场景 | 注入方式 |
|------|---------|
| 生产打包 | `node scripts/obfuscate_key.js "<真实密钥>" --embed` 生成混淆代码,粘贴进 `getCommandSecret()`(见 §11.1) |
| 开发调试 | 在 `getCommandSecret()` 顶部加 `return 'your-debug-secret';` 临时覆盖,提交前必须删除 |
| 自动化测试 | 通过环境变量 `NEXTCLAW_TEST_SIGN_SECRET=unit-test-secret-12345` 注入,需配合打包脚本读 env |

⚠️ 调试覆盖仅限本地,**禁止提交到任何远程分支**。

**Q12:`/api/command/report` 不带 Authorization,不会被人伪造回执吗?**
A:见 Q7。`AuthFilterConfig.TokenAuthFilter` 采用**反向白名单**机制:仅强制校验 5 类受保护路径
(`/api/admin/**`、`/api/html-shares/**`、`/api/library/**`、`/api/translate/**`、`/api/web-search/**`),
**其余全部直接放行**。`/api/command/report` 因不属于这 5 类而被**被动放行**。

---

## 十一、密钥注入与混淆(前端需要做的部分)

> ⚠️ **本节只覆盖前端实现**。§11.2–§11.5 是 `scripts/obfuscate_key.js` 工具脚本本身的使用方法,
> 仅**服务端发版人员**(负责换密钥、跑混淆脚本生成客户端代码)在每次密钥轮换时需要看。
> 前端**不需要**运行 `obfuscate_key.js`,只需要接收它生成的 `getCommandSecret()` 函数粘贴进代码。

### 11.1 客户端接入方式

```ts
// src/config/secret.ts (独立文件,不与业务逻辑混放)
// 下面这整段由服务端运维跑 obfuscate_key.js 生成后粘贴进来:

function getCommandSecret(): string {
  const DELIMITER = '9726';
  const FRAGS = '<混淆片段,由 obfuscate_key.js 生成>'.split(DELIMITER);
  const INDICES = [<混淆索引,由 obfuscate_key.js 生成>];
  return INDICES.map(i => FRAGS[i]).join('');
}

// [可选] 服务端可存储的密钥指纹,客户端自检用,不可逆推密钥
const KEY_HASH = '<哈希值,由 obfuscate_key.js 生成>';
```

> ⚠️ 白盒混淆**不是银弹**(动态调试仍可破解),但足够挡住静态分析与初级逆向。
> 如需更高安全性,Phase 2 改为服务端下发一次性签名凭证(本次不做)。

### 11.2–11.5 仅服务端/CI 维护者阅读

以下章节(`scripts/obfuscate_key.js` 的使用方法、生成示例、局限性、换密钥流程)**不需要前端阅读**。
完整内容见服务端维护文档 `热更新文档.md` §十二。

---

**最后更新**:2026-09-18 · v3.4
