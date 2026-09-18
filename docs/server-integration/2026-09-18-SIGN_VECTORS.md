# 签名测试向量 — 前端联调 (v3.4)

> **状态**:✅ 已通过 JS/Java 双端对拍(5/5)
> **生成时间**:2026-09-18
> **生成命令**:`node scripts/gen_sign_vectors.js`
> **对拍命令**:`node scripts/test_sign_vectors.js`

---

## 全局参数

| 字段 | 值 | 说明 |
|---|---|---|
| `secret` | `nextclaw-test-secret-20260917` | 测试密钥,与 `application.yml` 的 `nextclaw.command.sign-secret` 一致 |
| `expiresAt` | `1758000000000` | 测试用过期时间(远在 `Number.MAX_SAFE_INTEGER` 内),正式联调时用真实过期时间 |
| `issuedBy` | `admin-1001` | 测试 issuer |

> ⚠️ **生产部署时**:此 secret 必须替换为生产密钥。生产密钥只下发到客户端代码内,**不要写在 git 里**。

---

## 签名输入格式

### 命令下发签名(VEC1 ~ VEC6)

```
{action}:{commandId}:{paramsJson}:{expiresAt}:{issuedBy}:{mustAck}
```

### 脚本内容签名(VEC7)

```
script:{code}:{platform}:{timeoutSec}:{fromVersion}:{toVersion}:{scriptBody}
```

---

## 必须告诉前端的 6 个防呆点

> ⚠️ 这 6 条任何一条错,验签全挂。前端联调前必须逐条确认。

1. **`mustAck` 必须是字符串 `"true"` / `"false"`**,**不能传 boolean 类型**(`true` / `false`)
2. **`paramsJson` 必须用 `stableStringify`**(保留插入序),**禁止用字典序**(见下方实现)
3. **`expiresAt` 是数字字符串**(无引号),不要传 `"1758000000000"`
4. **`script:` 前缀是脚本内容签名专用**,VEC1-VEC6 的命令签名不要加这个前缀
5. **`fromVersion` / `toVersion` 为空时是空字符串 `""`**,不是 `null`
6. **HMAC-SHA256 结果是 hex 编码**(64 字符小写)

---

## 客户端 `stableStringify` 参考实现(JS)

```javascript
function stableStringify(o) {
  if (o === null || o === undefined) return '';
  if (typeof o !== 'object') return JSON.stringify(o);
  if (Array.isArray(o)) return '[' + o.map(stableStringify).join(',') + ']';
  // 关键:不要 .sort(),必须保留对象字面量的插入顺序
  const keys = Object.keys(o);
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(o[k])).join(',') + '}';
}

function payloadSig(action, commandId, params, expiresAt, issuedBy, mustAck) {
  const paramsJson = stableStringify(params);
  const input = `${action}:${commandId}:${paramsJson}:${expiresAt}:${issuedBy}:${mustAck}`;
  return crypto.createHmac('sha256', SECRET).update(input).digest('hex');
}

function contentSig(code, platform, timeoutSec, fromVersion, toVersion, scriptBody) {
  const input = `script:${code}:${platform}:${timeoutSec}:${fromVersion ?? ''}:${toVersion ?? ''}:${scriptBody}`;
  return crypto.createHmac('sha256', SECRET).update(input).digest('hex');
}
```

---

## VEC1 — REMEDIATION_SCRIPT windows(基础场景,3 字段)

```javascript
// 输入参数(注意插入序:code → platform → timeoutSec)
const params = {
  code: 'CLEAR_UPDATE_CACHE',
  platform: 'windows',
  timeoutSec: 30
};

// 签名输入拼接
const signInput = `REMEDIATION_SCRIPT:550e8400-e29b-41d4-a716-446655440000:{"code":"CLEAR_UPDATE_CACHE","platform":"windows","timeoutSec":30}:1758000000000:admin-1001:true`;

// 期望签名
const expectedSig = '7fcae6f1b2849fb50eff8c7edb6f231e04f7e2fc8215365a268469f3cb524871';
```

| 字段 | 值 |
|---|---|
| `action` | `REMEDIATION_SCRIPT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440000` |
| `paramsJson` | `{"code":"CLEAR_UPDATE_CACHE","platform":"windows","timeoutSec":30}` |
| `mustAck` | `true` |
| `signature` | `7fcae6f1b2849fb50eff8c7edb6f231e04f7e2fc8215365a268469f3cb524871` |

---

## VEC2 — REMEDIATION_SCRIPT mac(带版本范围,5 字段)

```javascript
const params = {
  code: 'CLEAR_UPDATE_CACHE',
  platform: 'mac',
  timeoutSec: 60,
  fromVersion: '1.2.0',
  toVersion: '2.0.0'
};

const signInput = `REMEDIATION_SCRIPT:550e8400-e29b-41d4-a716-446655440001:{"code":"CLEAR_UPDATE_CACHE","platform":"mac","timeoutSec":60,"fromVersion":"1.2.0","toVersion":"2.0.0"}:1758000000000:admin-1001:true`;

const expectedSig = '11d5a1282f8b883c1cc2847ddc428b7a096aafa85c8a612354a8b755f6454366';
```

| 字段 | 值 |
|---|---|
| `action` | `REMEDIATION_SCRIPT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440001` |
| `paramsJson` | `{"code":"CLEAR_UPDATE_CACHE","platform":"mac","timeoutSec":60,"fromVersion":"1.2.0","toVersion":"2.0.0"}` |
| `mustAck` | `true` |
| `signature` | `11d5a1282f8b883c1cc2847ddc428b7a096aafa85c8a612354a8b755f6454366` |

---

## VEC3 — FORCE_EXIT(用户踢出,2 字段)

```javascript
const params = {
  userId: 'u-1001',
  reason: 'abnormal-keepalive'
};

const signInput = `FORCE_EXIT:550e8400-e29b-41d4-a716-446655440002:{"userId":"u-1001","reason":"abnormal-keepalive"}:1758000000000:admin-1001:true`;

const expectedSig = '082eadf8f2251c88975e7992aa0e3925d609461629f91f5302a559b577a5fa29';
```

| 字段 | 值 |
|---|---|
| `action` | `FORCE_EXIT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440002` |
| `paramsJson` | `{"userId":"u-1001","reason":"abnormal-keepalive"}` |
| `mustAck` | `true` |
| `signature` | `082eadf8f2251c88975e7992aa0e3925d609461629f91f5302a559b577a5fa29` |

---

## VEC4 — KICK_OFFLINE(租户踢出,1 字段)

```javascript
const params = {
  tenantId: '100001'
};

const signInput = `KICK_OFFLINE:550e8400-e29b-41d4-a716-446655440003:{"tenantId":"100001"}:1758000000000:admin-1001:true`;

const expectedSig = 'c531a0f1bd0f29d6101caf274a5bfe895a28bc1af01684e170bcf662aa69c1b3';
```

| 字段 | 值 |
|---|---|
| `action` | `KICK_OFFLINE` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440003` |
| `paramsJson` | `{"tenantId":"100001"}` |
| `mustAck` | `true` |
| `signature` | `c531a0f1bd0f29d6101caf274a5bfe895a28bc1af01684e170bcf662aa69c1b3` |

---

## VEC5 — REMEDIATION_SCRIPT mustAck=false(关键场景,4 字段含 scriptBody)

```javascript
const params = {
  code: 'RESET_LOCAL_CACHE',
  platform: 'all',
  timeoutSec: 10,
  scriptBody: 'echo hi'
};

const signInput = `REMEDIATION_SCRIPT:550e8400-e29b-41d4-a716-446655440004:{"code":"RESET_LOCAL_CACHE","platform":"all","timeoutSec":10,"scriptBody":"echo hi"}:1758000000000:admin-1001:false`;

const expectedSig = '0800fafd3adcce3d41923de69351a08330eddc036e5395c77341d63073b821b6';

// ⚠️ 注意:mustAck=false 是字符串 "false",不是 boolean false
```

| 字段 | 值 |
|---|---|
| `action` | `REMEDIATION_SCRIPT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440004` |
| `paramsJson` | `{"code":"RESET_LOCAL_CACHE","platform":"all","timeoutSec":10,"scriptBody":"echo hi"}` |
| `mustAck` | **`false`**(关键) |
| `signature` | `0800fafd3adcce3d41923de69351a08330eddc036e5395c77341d63073b821b6` |

---

## VEC6 — 篡改样例(防呆用)

> **目的**:验证客户端 `verify` 在 `paramsJson` 被改 1 字时**必须返回 false**

```javascript
// 原始 VEC1 的合法签名
const validSig = '7fcae6f1b2849fb50eff8c7edb6f231e04f7e2fc8215365a268469f3cb524871';

// 但是 paramsJson 被改了:timeoutSec 30 → 31
const tamperedParams = {
  code: 'CLEAR_UPDATE_CACHE',
  platform: 'windows',
  timeoutSec: 31  // ← 被篡改
};

// 客户端验证时:用 validSig 验 tamperedParams
// EXPECTED_VERIFY_RESULT = false   ← 必须返回 false,不能因为 sig 看起来合法就放过
```

| 字段 | 值 |
|---|---|
| `action` | `REMEDIATION_SCRIPT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440000` |
| `paramsJson` | `{"code":"CLEAR_UPDATE_CACHE","platform":"windows","timeoutSec":31}` ← 篡改 |
| `mustAck` | `true` |
| `signature`(复用) | `7fcae6f1b2849fb50eff8c7edb6f231e04f7e2fc8215365a268469f3cb524871` |
| **期望 verify 结果** | **`false`** |

---

## VEC7 — 脚本内容签名(`script:` 前缀,跟 VEC1-VEC6 算法不同)

```javascript
const code = 'CLEAR_UPDATE_CACHE';
const platform = 'windows';
const timeoutSec = 30;
const fromVersion = '1.0.0';
const toVersion = '2.0.0';
const scriptBody = 'rmdir /s /q "%LOCALAPPDATA%\\nextclaw\\cache"';

// ⚠️ 注意 "script:" 前缀,与 VEC1-VEC6 不同
const signInput = `script:${code}:${platform}:${timeoutSec}:${fromVersion}:${toVersion}:${scriptBody}`;

const expectedSig = 'cf174ce33c2ce91d0e4f136e9f4ded4291c9b8cbbc37750e158f349b199682c3';
```

| 字段 | 值 |
|---|---|
| `code` | `CLEAR_UPDATE_CACHE` |
| `platform` | `windows` |
| `timeoutSec` | `30` |
| `fromVersion` | `1.0.0` |
| `toVersion` | `2.0.0` |
| `scriptBody` | `rmdir /s /q "%LOCALAPPDATA%\nextclaw\cache"` |
| `signature` | `cf174ce33c2ce91d0e4f136e9f4ded4291c9b8cbbc37750e158f349b199682c3` |

---

## 联调验收 checklist

前端拿到这 7 组向量后,联调时建议按下面顺序验证:

| 步骤 | 测试向量 | 期望 |
|---|---|---|
| 1 | VEC1 | `accepted:true`,command 进 dispatcher |
| 2 | VEC2 | `accepted:true`,version range 校验通过 |
| 3 | VEC3 | `accepted:true`,用户被踢 |
| 4 | VEC4 | `accepted:true`,租户被踢 |
| 5 | VEC5 | `accepted:true`,**`must_ack=false` 写入数据库** |
| 6 | VEC6 | `accepted:false`,服务器拒绝(篡改) |
| 7 | VEC7 | 脚本内容验签通过 |
| 8 | 幂等测试 | 同 `commandId` 重发,服务器返回"已处理",**不重复执行** |
| 9 | 时钟偏移 | 客户端时钟 +5 分钟,验签仍通过(因为 expiresAt 是绝对值) |
| 10 | mustAck=false | 客户端不回报,scanner **不入队**(60s 后表里 `status` 仍是 `SUCCESS`) |

---

## 联调窗口建议

v3.4 部署到测试环境后,建议约 **3 轮联调**:

| 轮次 | 主题 | 测试项 |
|---|---|---|
| 第 1 轮 | 基础 | VEC1-VEC4(命令下发) |
| 第 2 轮 | 边界 | VEC5(mustAck=false)+ VEC6(篡改样例) + VEC7(脚本内容签名) |
| 第 3 轮 | 异常路径 | 幂等重发 + 时钟偏移 + 客户端不回执 |

---

## 附录 A:向量维护说明

### 何时需要重新生成向量

以下任一情况必须重新生成并更新本文档:

1. **修改 `nextclaw.command.sign-secret`**(密钥变更)
2. **修改 `ScriptSigner.java` 的签名拼接顺序**
3. **修改 `RemediationScriptParams` / `ForceExitParams` / `KickOfflineParams` 的字段顺序**
4. **fastjson2 升级到新版本**(可能改变序列化顺序)

### 重新生成流程

```bash
# 1. 本地生成向量
node scripts/gen_sign_vectors.js > /tmp/vectors.txt

# 2. 跑 JS 端对拍
node scripts/test_sign_vectors.js

# 3. 触发 CI 跑 sign-vectors workflow,确认 Java 端通过
#    (push 到任意分支触发,或手动 GitHub Actions → Run workflow)

# 4. 4 项全部通过后,更新本文档
```

### CI 防呆

`.github/workflows/sign-vectors.yml` 在以下文件变更时**自动**跑对拍:
- `scripts/test_sign_vectors.js`
- `src/test/java/com/nextclaw/nextclaw/service/command/ScriptSignerTest.java`
- `src/main/java/com/nextclaw/nextclaw/service/command/ScriptSigner.java`
- `package.json`
- `.github/workflows/sign-vectors.yml`

如果 CI 失败,说明 Java 端和 JS 端算法不一致,**禁止合并 PR**,必须先修两端对齐再合并。

---

## 附录 B:服务端测试输出格式参考

`ScriptSignerTest#generateTestVectors` 在 `-Dtest.signVectors=true` 时输出格式:

```
[VEC1] paramsJson={"code":"CLEAR_UPDATE_CACHE","platform":"windows","timeoutSec":30} sig=7fcae6f1...
[VEC2] ...
```

CI workflow 通过 `grep 'sig='` 提取期望签名,与 JS 端对拍。
