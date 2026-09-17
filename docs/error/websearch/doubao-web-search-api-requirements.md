# NextWork 豆包 WebSearch 后端接口需求

## 1. 背景

NextWork 当前使用 OpenClaw 的 `web_search` 工具。由于普通用户环境通常没有独立的搜索 API 凭证，OpenClaw 可能返回：

```text
web_search is disabled or no provider is available
```

计划由 NextWork 后端统一代理豆包搜索，客户端不直接保存或调用豆包 API Key。

目标调用链：

```text
NextWork 客户端
  -> NextWork 后端 WebSearch 接口
  -> 豆包搜索服务
  -> 统一返回搜索结果
```

## 2. 接口定义

### 2.1 地址

建议接口：

```http
POST /api/web-search
```

如果后端已有统一版本前缀，也可以使用：

```http
POST /v1/web-search
```

### 2.2 请求头

```http
Content-Type: application/json
Authorization: Bearer <NextWork 用户 Token>
```

鉴权方式应沿用 NextWork 现有后端接口规范。

### 2.3 请求体

```json
{
  "query": "NextWork 最新版本信息",
  "count": 5,
  "language": "zh-CN",
  "country": "CN",
  "freshness": "week"
}
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `query` | string | 是 | 搜索关键词，建议限制为 1～500 字符 |
| `count` | number | 否 | 返回数量，范围 1～10，默认 5 |
| `language` | string | 否 | 语言，例如 `zh-CN`、`en-US` |
| `country` | string | 否 | 国家/地区，例如 `CN`、`US` |
| `freshness` | string | 否 | 时间范围，例如 `day`、`week`、`month`、`year` |

如果豆包暂不支持某个可选参数，建议忽略该参数，而不是直接返回参数错误。

## 3. 成功响应

建议统一返回：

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
      "publishedAt": "2026-09-13T10:00:00Z",
      "source": "example.com"
    }
  ],
  "relatedQueries": [],
  "searchTimeMs": 1260,
  "requestId": "req_abc123"
}
```

客户端最低依赖字段为：

```json
{
  "success": true,
  "results": [
    {
      "title": "页面标题",
      "url": "https://example.com",
      "snippet": "页面摘要"
    }
  ]
}
```

要求：

- `title` 为页面标题。
- `url` 必须是完整的 `http` 或 `https` URL。
- 不返回搜索引擎内部跳转 URL。
- 不返回重复 URL。
- 返回数量不超过请求中的 `count`。
- `snippet` 可以为空，但建议尽量返回。

如果豆包只返回“生成答案 + 引用链接”，也需要转换成上述 `results` 结构。原始答案可以通过可选字段保留：

```json
{
  "success": true,
  "provider": "doubao",
  "answer": "搜索总结",
  "results": [
    {
      "title": "来源标题",
      "url": "https://example.com",
      "snippet": "来源摘要"
    }
  ]
}
```

## 4. 失败响应和错误码

### 4.1 参数错误

HTTP 400：

```json
{
  "success": false,
  "error": {
    "code": "INVALID_QUERY",
    "message": "query 不能为空"
  },
  "requestId": "req_abc123"
}
```

### 4.2 未授权

HTTP 401 或 403：

```json
{
  "success": false,
  "error": {
    "code": "UNAUTHORIZED",
    "message": "用户未授权"
  },
  "requestId": "req_abc123"
}
```

### 4.3 豆包服务不可用

HTTP 502：

```json
{
  "success": false,
  "error": {
    "code": "DOUBAO_UNAVAILABLE",
    "message": "豆包搜索服务暂时不可用",
    "retryable": true
  },
  "requestId": "req_abc123"
}
```

### 4.4 超时

HTTP 504：

```json
{
  "success": false,
  "error": {
    "code": "SEARCH_TIMEOUT",
    "message": "搜索请求超时",
    "retryable": true
  },
  "requestId": "req_abc123"
}
```

建议后端调用豆包最多重试 1 次，总耗时不超过 15～20 秒，避免客户端长时间等待。

## 5. 后端实现要求

1. 豆包 API Key、签名密钥和租户凭证只能保存在服务端，不能下发到客户端。
2. 后端统一处理豆包鉴权、超时、重试、限流和错误转换。
3. 对 `query` 做长度限制和必要的安全校验。
4. 对返回 URL 做格式校验，只允许 `http`/`https`。
5. 对搜索结果去重，并优先保留标题、摘要完整的结果。
6. 建议单用户限流，例如每分钟 20 次，可按实际配额调整。
7. 日志不得记录 API Key、完整用户隐私内容或完整搜索上下文。
8. 记录以下可观测字段：

```text
requestId
userId（脱敏）
queryLength（不要记录完整 query）
provider
status
resultCount
latencyMs
errorCode
```

9. 失败时必须返回稳定、可枚举的错误码，方便客户端自动切换 browser 回退。
10. 建议增加测试环境/生产环境配置和灰度开关，便于比较豆包与其他搜索路径。

## 6. 开发前需要确认的问题

请后端或算法同学确认：

1. 豆包搜索使用哪个具体 API、模型或产品能力。
2. 豆包接口是结构化搜索结果，还是“答案 + 引用链接”。
3. 是否能稳定获取标题、URL、摘要。
4. 是否支持中文搜索、时间范围和返回数量。
5. 平均耗时、P95 耗时和超时时间。
6. QPS、每日次数、计费方式和配额限制。
7. 是否需要特殊请求头、签名或租户信息。
8. 是否允许返回外部网页 URL。
9. 测试环境和生产环境地址是否不同。
10. 是否提供测试凭证、测试账号和可复现的请求示例。

## 7. 验收测试

建议使用同一组查询对比豆包搜索和当前 browser 搜索：

```text
NextWork 官网
今天 AI 行业新闻
豆包搜索 API 文档
2026 年最新前端技术趋势
OpenClaw web_search
```

每个查询至少验证：

- 是否成功返回结果。
- 是否包含标题、URL 和摘要。
- URL 是否为完整可访问地址。
- 返回数量是否符合 `count`。
- 中文查询是否正常。
- 同一 URL 是否重复。
- 失败时是否返回明确错误码。
- 超时是否不超过 20 秒。
- API Key 是否不会出现在客户端和日志中。

建议目标：

```text
成功率 >= 95%
P95 延迟 <= 8 秒
有效 URL 比例 >= 95%
重复 URL 比例 <= 5%
```

同时记录：

- 首个有效结果耗时。
- 总调用次数。
- 返回结果数量。
- URL 可访问率。
- 结果相关性和时效性。
- 豆包服务失败后的回退成功率。

## 8. 客户端接入策略

后端接口稳定后，NextWork 计划采用以下策略：

```text
搜索发现：
  web_search
    -> NextWork 后端豆包搜索
    -> provider 失败时 browser 搜索
    -> browser 失败时 web-search Skill 兜底

明确 URL：
  web_fetch
    -> 静态内容直接返回
    -> 失败、动态页面或登录页面再使用 browser
```

provider 不可用时，客户端不应直接把 OpenClaw 的底层错误展示给用户，而应先执行回退；所有路径都失败后，再显示可理解的提示。

## 9. 后端交付物

本次开发至少需要交付：

1. 测试环境接口地址。
2. 请求和响应示例。
3. 鉴权方式或测试凭证说明。
4. 豆包实际返回样例。
5. 错误码说明。
6. 超时、重试和限流说明。
7. 一组可复现的测试结果。

