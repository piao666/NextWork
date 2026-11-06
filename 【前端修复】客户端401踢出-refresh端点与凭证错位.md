# 【前端修复】客户端 401 踢出：refresh 端点不存在 + 凭证错位（基于 8.1-merge 最新代码复核）

> 2026-11-04 排查结论，已按 `nextclaw-electron-web-8.1-merge` 最新代码逐条复核并标注行号。
> 所有服务端行为均已实测（附验证命令）。**平台后端无 bug，修复全部在客户端。**

## 一、现象（测试环境账号 123木头人 / 吴慧丽）

| 时间（北京时间） | 事件 |
|---|---|
| 11-03 17:30:14 | refresh 被拒 → 踢出 |
| 11-04 10:47:51 / 10:47:55 | refresh 被拒 ×2 → 踢出 |
| 11-04 10:50:29 | 重新登录成功，新 token 发放 |
| 11-04 10:58:01 | **新 token 仅 7.5 分钟后 refresh 又被拒 → 再踢** |

伴随两个接口持续 401：`GET https://model-api-test.maas.com.cn/api/user/quota`、`GET https://model-api-test.maas.com.cn/api/user/profile-summary`。

## 二、踢出的完整机制链（已闭环，逐环实测）

1. accessToken 到期（约 30 分钟）→ 客户端触发被动/主动刷新；
2. refresh 请求打到 **`POST https://zs-admin-{env}.maas.com.cn/admin-api/system/auth/refresh`**（`main.ts:7305`）；
3. **这个路径在平台后端不存在**——返回的是安全链兜底：HTTP 200 + `{"code":401,"msg":"账号未登录"}`；
4. 最新代码已把 `401` 加入 `TERMINAL_REFRESH_ERROR_CODES`（`authSessionManager.ts:66`，注释写明"401 是 zs-admin 刷新端点的账号未登录业务码，必须列在这里"）→ 判定**终态失败** → 清认证态 → 踢出回登录页。

> ⚠️ **对 2026-10-26 端点实测结论的纠正**：`main.ts:7300` 附近注释记录"端点实测：POST .../auth/refresh → HTTP 200 信封体，假 token 返回 {"code":401,...}，路径确认存在"——**这个判断是误判**。那个 401 恰恰是路径不存在的兜底响应（我今天对两个路径做了对照实测，见第四节）。因为当时用"假 token"测试，得到 401 后误以为"端点对了、只是 token 无效"。**实际上 refresh 从未成功过一次。**

## 三、修复项（按最新代码核对，两项未修、一项已修）

### 修复 ①（P0，踢出的直接根因）：refresh 端点与参数形态

**位置**：`src/main/main.ts:7305-7306`

```ts
getRefreshUrl: () => `${getNextclawAdminBaseUrl()}/admin-api/system/auth/refresh`,   // ← 端点错
buildRefreshRequestBody: refreshToken => JSON.stringify(withKeyfromBody({ refreshToken })),  // ← 参数形态错
```

**平台真实契约**（`AuthController`，已实测）：

```
POST https://zs-admin-{env}.maas.com.cn/admin-api/system/auth/refresh-token?refreshToken=<刷新令牌>
```

- **refreshToken 放 query 参数**——服务端是 `@RequestParam`，**JSON body 不生效**（现在发 body 就算端点对了也拿不到参数）；
- 无需 Authorization 头（@PermitAll）；网关侧继续带 `tenant-id` 头没有问题；
- 成功响应：

```json
{ "code": 0, "msg": "", "data": { "accessToken": "...", "refreshToken": "...", "expiresTime": "2026-12-04 10:50:29" } }
```

- 失败响应（刷新令牌无效/已过期）：

```json
{ "code": 400, "msg": "无效的刷新令牌", "data": "无效的刷新令牌" }
```

**authSessionManager 的判定逻辑无需改动**：成功路径 `response.ok && code===0 && data.accessToken` 与新契约完全匹配；`code:401`（本次不会再出现）和 `400/无效的刷新令牌` 都应保持终态语义（400 建议也加入终态判定或至少确保不会无限瞬态重试）。

**修改示例**：

```ts
getRefreshUrl: () => `${getNextclawAdminBaseUrl()}/admin-api/system/auth/refresh-token`,
// buildRefreshRequestBody 改为拼 query（或保留函数改为返回空 body，token 拼进 URL）
```

### 修复 ②（已修，确认即可）：refresh 域名已切到平台

`getRefreshUrl` 已使用 `getNextclawAdminBaseUrl()`（`endpoints.ts:132`，zs-admin-{env} 域名），不再复用会被 newapi_config 覆盖的 `getServerApiBaseUrl()`。**此项 2026-10-26 之后已修好，无需再动**，相关注释可同步更正（其中"路径确认存在"的实测结论按第二节更正）。

### 修复 ③（P1，持续 401 刷屏）：仍有调用把平台 accessToken 发给 New-API

最新代码大部分业务调用已切到 `getAppBackendBaseUrl()`（自研后端，404 熔断自洽），**但仍有残留**：

| 位置 | 问题 |
|---|---|
| `src/main/main.ts:10103`（`GetProfileSummary` IPC） | `const serverBaseUrl = getServerApiBaseUrl()` → **profile-summary 打到 New-API**（`https://model-api-test.maas.com.cn/api/user/profile-summary`）→ New-API 无此路由，且不认平台 token → 401 `AUTH_UNAUTHORIZED`。**前端报障的 401 URL 就是这一处**。同时注意：`businessApiMeltdown` 熔断器**只认 404**，401 不熔断 → 持续刷 |
| `src/main/main.ts:10122`（`ClaimCreditsFinalReward`） | 同样用 `getServerApiBaseUrl()`，`/api/credits-reset-campaign/...` 同类问题 |
| 旧版本构建（测试中在用的客户端）的 `/api/user/quota` 预热 | 旧代码 `serverBaseUrl = getServerApiBaseUrl()` → quota 预热打 New-API → 401。**新代码已改 `getAppBackendBaseUrl()`（404 熔断）✓**，确认测试环境客户端升级到新构建后此项自消 |

**修复方向**：这两处把 `getServerApiBaseUrl()` 换成正确的后端域名（若属自研后端路由 → `getAppBackendBaseUrl()`；若需要平台能力 → `getNextclawAdminBaseUrl()` + 对应的 admin-api 接口）。**企业余额/配额展示**如需走平台，用：

```
GET https://zs-admin-{env}.maas.com.cn/admin-api/system/enterprise/balance?id={deptId}
请求头: Authorization: Bearer <平台accessToken>  +  tenant-id: <企业ID>
响应: { "code": 0, "data": { "deptId": 142, "balance": 9389.41 } }   // balance 单位为元
```

另建议：`businessApiMeltdown` 对 **401 + New-API 域名**的组合也做冷却（或对 getServerApiBaseUrl 域名上的非模型类路径直接告警），避免同类残留再刷日志。

## 四、验证命令（修复后自测）

```bash
# ① 真实端点（成功形态需有效 refreshToken）
curl -s -X POST "https://zs-admin-test.maas.com.cn/admin-api/system/auth/refresh-token?refreshToken=<有效token>"
# 期望: {"code":0,"data":{"accessToken":...,"refreshToken":...,"expiresTime":...}}

# ② 无效 token → 400（终态语义）
curl -s -X POST "https://zs-admin-test.maas.com.cn/admin-api/system/auth/refresh-token?refreshToken=fake"
# 期望: {"code":400,"msg":"无效的刷新令牌",...}

# ③ 旧端点对照（证明 200+401 是"路径不存在"的兜底，而不是鉴权结果）
curl -s -X POST "https://zs-admin-test.maas.com.cn/admin-api/system/auth/refresh" -H "Content-Type: application/json" -d '{"refreshToken":"x"}'
# → {"code":401,"msg":"账号未登录",...}   ← 与旧端点随机路径返回一致，属安全链兜底

# ④ New-API 上不存在这些业务路径
curl -s -X POST "https://model-api-test.maas.com.cn/api/auth/refresh" -d '{}'
# → 404 {"error":{"message":"Invalid URL (POST /api/auth/refresh)",...}}
```

功能验证清单：

1. 登录后放置超过 accessToken 有效期 → 触发被动刷新 → **不再踢出**，静默换新 token（日志应出现一次成功的 refresh-token 调用）；
2. 两窗口并发触发刷新 → 合并刷新逻辑在新端点下仍生效；
3. 用已登出/过期的 refreshToken 刷新 → 走终态 → 干净回到登录页，不卡"暂时不可用"循环；
4. 启动后 quota 预热 / profile-summary 不再出现对 `model-api-test.maas.com.cn` 的请求（网络面板确认）。

## 五、背景说明

- 平台后端无 bug：`refresh-token` 端点、token 发放/校验、余额接口均实测正常；"7.5 分钟被踢"是 token 到期后 refresh 打错端点无法续期的必然结果；
- 11-03 17:30 首次踢出时间与 New-API 升级窗口重合只是触发频率变化，不是服务端原因；
- 同日的"企业余额显示 0"是服务端另一个独立故障（已修复），与本文档三个问题互不相干。
