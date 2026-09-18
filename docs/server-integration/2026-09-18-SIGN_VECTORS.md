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

### 两层语义先分清(最常被搞混)

| 层 | 是什么 | 客户端怎么处理 |
|---|---|---|
| **协议层** | WebSocket payload 里 `mustAck` 字段 | boolean 类型,客户端读 `payload.mustAck === true` 判断要不要上报回执 |
| **签名层** | HMAC 输入拼接里的 `mustAck` 段 | **字符串** `"true"` / `"false"`,客户端验签时按字符串拼 |

> ⚠️ **签名层用 `"true"`/`"false"` 不是因为协议是这样,而是因为 HMAC 输入按字面拼接时,JS 的 `true`/`false` 默认会变成 `"true"`/`"false"`,Java `Boolean.toString()` 也是 `"true"`/`"false"`,刚好一致。但如果客户端代码里用 `${payload.mustAck}` 显式转字符串,要确保结果是 `"true"`/`"false"` 而非 `"True"`/`"False"` 之类。

### 6 条防呆点

1. **协议层 `mustAck` 是 boolean,签名层 `mustAck` 是字符串 `"true"` / `"false"`**——不要在同一行代码里混用两种类型
2. **服务端 paramsJson 顺序由 fastjson2 插入序决定,客户端直接用 `payload.paramsJson`,不要 stableStringify / 不要 sort**——客户端零序列化责任,详见 `热更新文档.md` §8.1 铁律
3. **`expiresAt` 是数字字符串**(无引号),不要传 `"1758000000000"`
4. **`script:` 前缀是脚本内容签名专用**,VEC1-VEC6 的命令签名不要加这个前缀
5. **`fromVersion` / `toVersion` 为空时是空字符串 `""`**,不是 `null`
6. **HMAC-SHA256 结果是 hex 编码**(64 字符小写)

---

## 客户端签名实现(JS 参考)

> ⚠️ **客户端不需要自己实现 stableStringify**。服务端用 fastjson2 序列化 params 时按字段声明顺序输出,客户端直接用 `payload.paramsJson` 字面拼接即可。本节示例仅供"理解算法"用,**生产代码里不要把 stableStringify 搬过去**。
> 铁律详见 `热更新文档.md` §8.1。

```javascript
// ============= 服务端算法参考(不要复制到生产客户端)=============
// 服务端用 fastjson2 序列化 params,字段顺序由 DTO 声明顺序决定
// 客户端只要用 payload.paramsJson 原样拼,无需 stableStringify

function payloadSig(action, commandId, paramsJson, expiresAt, issuedBy, mustAck) {
  // 注意:签名层 mustAck 用的是字符串 "true" / "false"
  // (payload.mustAck 是 boolean;这里按字符串拼,JS 默认 toString 也一致)
  const input = `${action}:${commandId}:${paramsJson}:${expiresAt}:${issuedBy}:${mustAck}`;
  return crypto.createHmac('sha256', SECRET).update(input).digest('hex');
}

function contentSig(code, platform, timeoutSec, fromVersion, toVersion, scriptBody) {
  // ⚠️ "script:" 前缀是脚本内容签名专用,与主链路算法不同
  const input = `script:${code}:${platform}:${timeoutSec}:${fromVersion ?? ''}:${toVersion ?? ''}:${scriptBody}`;
  return crypto.createHmac('sha256', SECRET).update(input).digest('hex');
}

// ============= 客户端生产代码应该长这样 =============
// 1. 收到 WebSocket 消息 → 解析 payload
// 2. 验证签名:把 payload.paramsJson 直接拼进 HMAC 输入,不要 stableStringify
// 3. 验证 expiresAt:now() < payload.expiresAt + 60_000(±60 秒容忍,见 CLIENT_GUIDE Q8)
// 4. 验证 mustAck:payload.mustAck === true 才决定要不要上报回执
```

---

## VEC1 — REMEDIATION_SCRIPT windows(基础场景,含 scriptBodySignature)

> ✅ **字段已对齐 `RemediationScriptParams` DTO 真实下发格式**
> 字段顺序由 DTO 声明顺序决定:code → platform → timeoutSec → fromVersion → toVersion → scriptBodySignature。
>
> ⚠️ **注意**:`scriptBodySignature` 是**内容签名**(防 scriptBody 在 DB 被篡改),与 payload 级的链路签名是**两层独立签名**。
> `scriptBodySignature` = `signContent("CLEAR_UPDATE_CACHE","windows",30,"1.0.0","2.0.0","")`。

```javascript
// 真实下发参数(模拟管理端 /api/admin/remediation/dispatch 调用)
const params = {
  code: 'CLEAR_UPDATE_CACHE',     // 脚本编码
  platform: 'windows',            // 目标平台
  timeoutSec: 30,                 // 客户端执行超时(秒)
  fromVersion: '1.0.0',          // 适用版本下界(含)
  toVersion: '2.0.0',             // 适用版本上界(含)
  scriptBodySignature: '54736d270e050d604fbb5535819f58ebaeff9bbb3a83ece091ab759525aa2cc0'  // 内容签名
};

const signInput = `REMEDIATION_SCRIPT:550e8400-e29b-41d4-a716-446655440000:{"code":"CLEAR_UPDATE_CACHE","platform":"windows","timeoutSec":30,"fromVersion":"1.0.0","toVersion":"2.0.0","scriptBodySignature":"54736d270e050d604fbb5535819f58ebaeff9bbb3a83ece091ab759525aa2cc0"}:1758000000000:admin-1001:true`;

const expectedSig = 'a092a480c21ffd65ef2d21e967bd670e1a661fe9bd56dba144e33de70679b9f9';
```

| 字段 | 值 |
|---|---|
| `action` | `REMEDIATION_SCRIPT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440000` |
| `paramsJson` | `{"code":"CLEAR_UPDATE_CACHE","platform":"windows","timeoutSec":30,"fromVersion":"1.0.0","toVersion":"2.0.0","scriptBodySignature":"54736d270e050d604fbb5535819f58ebaeff9bbb3a83ece091ab759525aa2cc0"}` |
| `mustAck` | `true` |
| `signature` | `a092a480c21ffd65ef2d21e967bd670e1a661fe9bd56dba144e33de70679b9f9` |

---

## VEC2 — REMEDIATION_SCRIPT mac(带版本范围,含 scriptBodySignature)

```javascript
const params = {
  code: 'CLEAR_UPDATE_CACHE',
  platform: 'mac',
  timeoutSec: 60,
  fromVersion: '1.2.0',
  toVersion: '2.0.0',
  scriptBodySignature: '06db78dcf4d40fd57bff3231c02ebcbf3be2a374a9e55bde140f19e48af2da55'
};

const signInput = `REMEDIATION_SCRIPT:550e8400-e29b-41d4-a716-446655440001:{"code":"CLEAR_UPDATE_CACHE","platform":"mac","timeoutSec":60,"fromVersion":"1.2.0","toVersion":"2.0.0","scriptBodySignature":"06db78dcf4d40fd57bff3231c02ebcbf3be2a374a9e55bde140f19e48af2da55"}:1758000000000:admin-1001:true`;

const expectedSig = '1e9763359db6fd9c0d3cae56cc72880695978722779383a3caab576e32c90378';
```

| 字段 | 值 |
|---|---|
| `action` | `REMEDIATION_SCRIPT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440001` |
| `paramsJson` | `{"code":"CLEAR_UPDATE_CACHE","platform":"mac","timeoutSec":60,"fromVersion":"1.2.0","toVersion":"2.0.0","scriptBodySignature":"06db78dcf4d40fd57bff3231c02ebcbf3be2a374a9e55bde140f19e48af2da55"}` |
| `mustAck` | `true` |
| `signature` | `1e9763359db6fd9c0d3cae56cc72880695978722779383a3caab576e32c90378` |

---

## VEC3 — FORCE_EXIT(3 字段,delaySec/userMessage/requireAck)

> ✅ **字段已对齐 `CommandAdminController#forceExit` 真实下发格式**
> (`ForceExitParams` DTO,字段顺序由 DTO 声明序决定:delaySec → userMessage → requireAck)
> 客户端实现 `paramsJson` 反序列化时,字段顺序不重要,但**字段名必须一致**。
> 注意 `requireAck` 与 payload 级 `mustAck` 是冗余关系(链路层 + 参数层双备份)。

```javascript
// 真实下发参数(模拟管理端 /api/admin/command/force-exit 调用)
const params = {
  delaySec: 30,                                   // 倒计时秒数
  userMessage: '管理员已强制下线,您的账号涉嫌违规操作',  // 弹窗文案
  requireAck: true                                // 参数层冗余(链路层 payload.mustAck 也带)
};

const signInput = `FORCE_EXIT:550e8400-e29b-41d4-a716-446655440002:{"delaySec":30,"userMessage":"管理员已强制下线,您的账号涉嫌违规操作","requireAck":true}:1758000000000:admin-1001:true`;

const expectedSig = 'aa58dee89cce5b08bc29454138cb682af1c924af4e02f87f4a8e0a8a25b03a92';
```

| 字段 | 值 |
|---|---|
| `action` | `FORCE_EXIT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440002` |
| `paramsJson` | `{"delaySec":30,"userMessage":"管理员已强制下线,您的账号涉嫌违规操作","requireAck":true}` |
| `mustAck` | `true` |
| `signature` | `aa58dee89cce5b08bc29454138cb682af1c924af4e02f87f4a8e0a8a25b03a92` |

---

## VEC4 — KICK_OFFLINE(2 字段,reason/userMessage)

> ✅ **字段已对齐 `CommandAdminController#kickOffline` 真实下发格式**
> (`KickOfflineParams` DTO,字段顺序:reason → userMessage)
>
> ⚠️ **tenantId 不在 paramsJson 里**。`tenantId` 走 `CommandDispatcher.dispatch(action, tenantId, ...)` 的第 2 参数,
> 客户端收到的 `payload.paramsJson` 里**没有 tenantId 字段**,但 `payload.commandId` 关联的下发历史(`command_dispatch_record` 表)有。
> 客户端要做"按 tenantId 过滤"的本地判断时,只能等 Phase 2 加 tenantId 字段到 DTO,目前不支持。

```javascript
// 真实下发参数(模拟管理端 /api/admin/command/kick-offline 调用)
const params = {
  reason: 'ADMIN_ACTION',                            // 原因码,客户端按 Q3 维护映射表
  userMessage: '您已被管理员踢下线,请联系管理员'    // 登录页 banner 文案
};

const signInput = `KICK_OFFLINE:550e8400-e29b-41d4-a716-446655440003:{"reason":"ADMIN_ACTION","userMessage":"您已被管理员踢下线,请联系管理员"}:1758000000000:admin-1001:true`;

const expectedSig = '2037606c8a8c58d29408076ba96cf1bf42ac54b0c0f05396f68b7af69a86e3b1';
```

| 字段 | 值 |
|---|---|
| `action` | `KICK_OFFLINE` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440003` |
| `paramsJson` | `{"reason":"ADMIN_ACTION","userMessage":"您已被管理员踢下线,请联系管理员"}` |
| `mustAck` | `true` |
| `signature` | `2037606c8a8c58d29408076ba96cf1bf42ac54b0c0f05396f68b7af69a86e3b1` |

---

## VEC5 — REMEDIATION_SCRIPT mustAck=false(5 字段含 scriptBody+scriptBodySignature)

> ⚠️ **REMEDIATION_SCRIPT 有两层签名,不要混**:
>
> | 层 | 字段 | 算法 | 校验时机 |
> |---|---|---|---|
> | **链路签名** | `payload.signature` | `sign(action+commandId+paramsJson+expiresAt+issuedBy+mustAck)` | 客户端收到 payload 时 |
> | **内容签名** | `params.scriptBodySignature` | `signContent("script:"+code+platform+timeoutSec+fromVersion+toVersion+scriptBody)` | 客户端在沙箱执行前,**直接读 `params.scriptBodySignature` 对比,无需额外 API** |

> ⚠️ **mustAck=false 时 signature 是字符串 `"false"`,不是 boolean false**。

```javascript
// 真实下发参数(模拟管理端 /api/admin/remediation/dispatch 调用)
const params = {
  code: 'RESET_LOCAL_CACHE',
  platform: 'all',       // windows | mac | all
  timeoutSec: 10,
  scriptBody: 'echo hi',
  scriptBodySignature: 'b77abb95f4b2841e8b58e82a4928401f360633503cfbd6cdeb4b775303a85e30'
};

const signInput = `REMEDIATION_SCRIPT:550e8400-e29b-41d4-a716-446655440004:{"code":"RESET_LOCAL_CACHE","platform":"all","timeoutSec":10,"scriptBody":"echo hi","scriptBodySignature":"b77abb95f4b2841e8b58e82a4928401f360633503cfbd6cdeb4b775303a85e30"}:1758000000000:admin-1001:false`;

const expectedSig = '9f6279eb2300b73f3a9c9beefb56e78923cc2d6d8abecd98eb42bd082bbeabd8';
```

| 字段 | 值 |
|---|---|
| `action` | `REMEDIATION_SCRIPT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440004` |
| `paramsJson` | `{"code":"RESET_LOCAL_CACHE","platform":"all","timeoutSec":10,"scriptBody":"echo hi","scriptBodySignature":"b77abb95f4b2841e8b58e82a4928401f360633503cfbd6cdeb4b775303a85e30"}` |
| `mustAck` | **`false`** |
| `signature` | `9f6279eb2300b73f3a9c9beefb56e78923cc2d6d8abecd98eb42bd082bbeabd8` |

---

## VEC6 — 篡改样例(防呆用)

> **目的**:验证客户端 `verify` 在 `paramsJson` 被改 1 字时**必须返回 false**
>
> ⚠️ **VEC6 的 paramsJson 包含 scriptBodySignature,但 signature 用的是 VEC1 链路签名(签名输入不含 scriptBodySignature 字段的改动)**。客户端验签时,重算会发现不匹配,verify 返回 false。

```javascript
// VEC1 的合法链路签名(重新生成后)
const validSig = 'a092a480c21ffd65ef2d21e967bd670e1a661fe9bd56dba144e33de70679b9f9';

// paramsJson 被改了:timeoutSec 30 → 31(内容签名不变,因为 scriptBody 没变)
const tamperedParams = {
  code: 'CLEAR_UPDATE_CACHE',
  platform: 'windows',
  timeoutSec: 31,                                  // ← 被篡改
  fromVersion: '1.0.0',
  toVersion: '2.0.0',
  scriptBodySignature: '54736d270e050d604fbb5535819f58ebaeff9bbb3a83ece091ab759525aa2cc0'
};

// 客户端验证时:用 validSig 验 tamperedParams
// EXPECTED_VERIFY_RESULT = false   ← 必须返回 false,不能因为 sig 看起来合法就放过
```

| 字段 | 值 |
|---|---|
| `action` | `REMEDIATION_SCRIPT` |
| `commandId` | `550e8400-e29b-41d4-a716-446655440000` |
| `paramsJson` | `{"code":"CLEAR_UPDATE_CACHE","platform":"windows","timeoutSec":31,"fromVersion":"1.0.0","toVersion":"2.0.0","scriptBodySignature":"54736d270e050d604fbb5535819f58ebaeff9bbb3a83ece091ab759525aa2cc0"}` ← 篡改 |
| `mustAck` | `true` |
| `signature`(复用) | `a092a480c21ffd65ef2d21e967bd670e1a661fe9bd56dba144e33de70679b9f9` |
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
| 9 | 时钟偏移 | 客户端时钟 +5 分钟,**过期判定**仍有效(`expiresAt` 是绝对 epoch millis,服务端按 `now() > expiresAt` 判断;±60 秒容忍见 `CLIENT_GUIDE.md` Q8)。注意:**验签本身与客户端时钟无关**,验签只用 payload 里的字段,不看本地时间 |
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
[VEC1] paramsJson={"code":"CLEAR_UPDATE_CACHE","platform":"windows","timeoutSec":30,"fromVersion":"1.0.0","toVersion":"2.0.0","scriptBodySignature":"54736d27..."} sig=a092a480c21ffd65...
[VEC2] paramsJson={"code":"CLEAR_UPDATE_CACHE","platform":"mac","timeoutSec":60,"fromVersion":"1.2.0","toVersion":"2.0.0","scriptBodySignature":"06db78dc..."} sig=1e9763359db6fd9c...
[VEC3] paramsJson={"delaySec":30,"userMessage":"管理员已强制下线,您的账号涉嫌违规操作","requireAck":true} sig=aa58dee89cce5b08...
[VEC4] paramsJson={"reason":"ADMIN_ACTION","userMessage":"您已被管理员踢下线,请联系管理员"} sig=2037606c8a8c58d2...
[VEC5] paramsJson={"code":"RESET_LOCAL_CACHE","platform":"all","timeoutSec":10,"scriptBody":"echo hi","scriptBodySignature":"b77abb95..."} sig=9f6279eb2300b73f...
```

CI workflow 通过 `grep 'sig='` 提取期望签名,与 JS 端对拍。

> 注:输出中的 `paramsJson` 顺序由 `fastjson2` 按字段声明顺序序列化决定;
> 前端实现 `JSON.parse(payload.paramsJson)` 时字段顺序无关,只取字段名即可。
