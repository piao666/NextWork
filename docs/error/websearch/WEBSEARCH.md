# 豆包 WebSearch 接口

## 1. 概述

NextWork 后端统一代理豆包搜索服务，作为对 OpenClaw `web_search` 工具不可用场景的兜底方案。
客户端不直接保存或调用豆包 API Key，所有凭证仅保存在服务端。

调用链：

```text
NextWork 客户端
  -> NextWork 后端 /api/web-search
  -> DoubaoSearchClient
  -> 豆包搜索服务
  -> 统一返回搜索结果
```

- **使用方**：客户端 / 管理端在调用「搜索发现」功能时调用
- **鉴权**：Bearer Token（与现有接口一致；通过 `AuthFilterConfig` 中的 `TokenAuthFilter` 校验）
- **Swagger Tag**：`Web搜索`
- **请求方式**：`POST`
- **灰度开关**：`nextclaw.doubao-search.enabled`（默认 `true`）

## 2. 接口信息

| 项 | 值 |
| --- | --- |
| Method | `POST` |
| URL | `/api/web-search` |
| Content-Type | `application/json` |
| 鉴权 | `Authorization: Bearer <token>`（沿用现有 Token 鉴权） |
| 超时建议 | ≥ 10s（豆包 read-timeout-ms=10000；客户端最长等待 20s） |
| 限流 | 单用户每分钟 20 次（`nextclaw.doubao-search.rate-limit-per-minute`） |

## 3. 请求

### 3.1 Headers

| 名称 | 必填 | 说明 |
| --- | --- | --- |
| `Authorization` | 是 | `Bearer <token>`，与项目其它接口一致 |
| `Content-Type` | 是 | `application/json` |

### 3.2 Body

```json
{
  "query": "NextWork 最新版本信息",
  "count": 5,
  "language": "zh-CN",
  "country": "CN",
  "freshness": "week"
}
```

### 3.3 字段说明

| 字段 | 类型 | 必填 | 限制 | 说明 |
| --- | --- | --- | --- | --- |
| `query` | `string` | 是 | 1~100 字符 | 搜索关键词；超出范围或为空时返回 `INVALID_QUERY` |
| `count` | `int` | 否 | 1~10，默认 5 | 返回条数；超出范围会被自动收敛到 1~10 |
| `language` | `string` | 否 | — | 语言（如 `zh-CN`、`en-US`）；豆包暂不支持，服务端静默忽略 |
| `country` | `string` | 否 | — | 国家/地区（如 `CN`、`US`）；豆包暂不支持，服务端静默忽略 |
| `freshness` | `string` | 否 | `day`/`week`/`month`/`year` | 时间范围，会映射为豆包的 `OneDay`/`OneWeek`/`OneMonth`/`OneYear`；其它值忽略 |

> **注意**：`language`、`country` 字段豆包搜索暂不支持，后端不会传给豆包，也不会报错，仅静默忽略，便于后续兼容扩展。

## 4. 响应

### 4.1 成功响应

HTTP 200：

```json
{
  "success": true,
  "provider": "doubao",
  "query": "NextWork 最新版本信息",
  "results": [
    {
      "title": "NextWork 官方网站",
      "url": "https://example.com",
      "snippet": "页面摘要内容",
      "publishedAt": "2026-09-13T10:00:00+08:00",
      "source": "example.com",
      "authorityLevel": 1,
      "authorityDescription": "非常权威"
    }
  ],
  "searchTimeMs": 1260,
  "requestId": "bf7000b95f474fbd"
}
```

### 4.2 字段说明

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `success` | `boolean` | 是否成功 |
| `provider` | `string` | 当前固定为 `doubao` |
| `query` | `string` | 回传查询词（用于前端确认） |
| `results` | `SearchResult[]` | 搜索结果数组（详见 4.3） |
| `relatedQueries` | `string[]` | 相关搜索推荐（保留字段，当前为空） |
| `searchTimeMs` | `long` | 后端处理耗时（毫秒） |
| `requestId` | `string` | 本次请求 ID，便于日志追踪 |
| `answer` | `string` | 豆包"答案 + 引用"模式下的总结（保留字段） |

### 4.3 SearchResult 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `title` | `string` | 页面标题 |
| `url` | `string` | 完整 URL，仅 `http`/`https`；非 http/https 的 URL 会被过滤 |
| `snippet` | `string` | 页面摘要，超过 500 字符会被截断为 `xxx...` |
| `publishedAt` | `string` | 发布时间（ISO 8601，含时区） |
| `source` | `string` | 来源站点名 |
| `authorityLevel` | `int` | 权威等级：1=非常权威，2=正常权威，3=一般权威，4=一般不权威 |
| `authorityDescription` | `string` | 权威描述（如"非常权威"） |

> **去重**：相同 URL（不区分大小写）只保留第一条。
> **过滤**：无 URL 或非 `http`/`https` 的结果会被丢弃。
> **数量**：实际返回数 ≤ 请求中的 `count`。

## 5. 错误码

> 错误响应统一在 controller 层被拦截后转 `WebSearchResponse.error(...)`，
> 即便抛异常也仍然返回 HTTP 200，业务层根据 `success` 与 `error.code` 判断。

### 5.1 错误响应格式

```json
{
  "success": false,
  "error": {
    "code": "INVALID_QUERY",
    "message": "query 不能为空",
    "retryable": false
  },
  "requestId": "req_abc123"
}
```

### 5.2 错误码列表

| 错误码 | HTTP 等价 | retryable | 触发场景 |
| --- | --- | --- | --- |
| `INVALID_QUERY` | 400 | `false` | `query` 为空、超长（>100 字符）或参数校验失败 |
| `UNAUTHORIZED` | 401 | `false` | 豆包返回 401/403，或豆包错误码 10401/10403 |
| `DOUBAO_UNAVAILABLE` | 502 | `true` | 豆包 5xx、网络层异常、10408/10409/10410/10412（服务未开通）、其它未知业务错误 |
| `SEARCH_TIMEOUT` | 504 | `true` | 读/连超时、连接拒绝（`ResourceAccessException`） |
| `RATE_LIMITED` | 429 | `true` | 豆包错误码 700429 |
| `QUOTA_EXCEEDED` | 429 | `false` | 豆包错误码 10406（额度用尽） |
| `INTERNAL_ERROR` | 500 | `true` | 请求序列化失败、豆包错误码 10500（豆包内部错误，可重试）、未知异常 |

> **客户端建议**：根据 `error.retryable` 决定是否重试；非 `retryable` 的错误应直接回退到其它搜索路径或展示提示。

## 6. 配置项

`application.yml` 中以 `nextclaw.doubao-search` 为前缀：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `api-key` | `${DOUBAO_SEARCH_API_KEY:}` | 豆包 API Key，**强烈建议走环境变量**，勿硬编码 |
| `api-url` | `https://open.feedcoopapi.com/search_api/web_search` | 豆包接口地址 |
| `connect-timeout-ms` | `5000` | 连接超时 |
| `read-timeout-ms` | `10000` | 读超时 |
| `enabled` | `true` | 是否启用（灰度开关：false 时调用直接返回 `DOUBAO_UNAVAILABLE`） |
| `default-count` | `10` | 默认返回条数 |
| `max-count` | `50` | 最大返回条数（`WebSearchRequest.count` 实际上限为 10） |
| `rate-limit-per-minute` | `20` | 单用户每分钟限流次数（0=不限） |

## 7. 实现要点

1. **API Key 不下发**：豆包凭证仅服务端持有，调用豆包时通过 `Authorization: Bearer <api-key>` 头注入。
2. **错误映射**：见 `DoubaoSearchClient#handleApiError`，豆包业务错误码（`CodeN`）转换为统一错误码。
3. **参数校验**：`query` 走 `jakarta.validation` 校验，长度限制 1~100。
4. **结果清洗**：URL 必须 `http`/`https`、URL 去重、摘要截断（>500 字符）。
5. **灰度开关**：`enabled=false` 时直接抛 `DOUBAO_UNAVAILABLE`，便于客户端 fallback。
6. **日志脱敏**：仅记录 `query` 长度，不记录完整 query；不打印 API Key。

## 8. 调试与测试

### 8.1 Swagger UI

```text
http://localhost:8080/doc.html
```

在 Knife4j 页面选择「Web搜索」标签即可发起联调。

### 8.2 cURL 示例

```bash
curl -X POST "http://localhost:8080/api/web-search" \
  -H "Authorization: Bearer <your-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "NextWork 最新版本信息",
    "count": 5,
    "freshness": "week"
  }'
```

### 8.3 建议验收用例

- `NextWork 官网`
- `今天 AI 行业新闻`
- `豆包搜索 API 文档`
- `2026 年最新前端技术趋势`
- `OpenClaw web_search`

每个用例至少验证：返回 title/url/snippet、URL 可访问、中文正常、无重复 URL、错误码稳定。

## 9. 变更记录

| 版本 | 日期 | 说明 |
| --- | --- | --- |
| 0.0.1-SNAPSHOT | 2026-09-14 | 初版：豆包搜索代理接口，支持中英文、`freshness` 时间过滤、灰度开关 |
