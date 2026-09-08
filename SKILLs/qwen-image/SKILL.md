---
name: qwen-image
description: Generate AI images using Qwen/Wan image models via DashScope (Alibaba Cloud). Supports text-to-image (T2I), image editing (I2I), and multi-image output. Use this skill when the user wants to create, generate, or edit images.
official: true
version: 1.0.0
---

# Qwen Image 生成

使用阿里云百炼（DashScope）平台调用 Qwen/Wan 系列图片生成模型，支持文生图（T2I）、图生图（I2I）、组图生成等功能。

## 配置

- **Base URL**: `https://dashscope.aliyuncs.com/compatible-mode/v1`
- **API Key**: 从 `DASHSCOPE_API_KEY`（或 `QWEN_API_KEY`）环境变量读取
- **认证方式**: `Authorization: Bearer {API_KEY}`

LobsterAI 会自动从已启用的 Qwen（通义）服务商配置中注入 `DASHSCOPE_API_KEY`，无需手动配置。

## 工作流程

1. **提交请求** — 调用 `/v1/images/generations` 接口
2. **等待生成** — 同步处理，通常 20-60 秒
3. **下载图片** — 从返回的 URL 下载图片文件

## 配额和限制

- 图片 URL 有效期为 **24 小时**，请及时下载保存
- 不同模型的限流不同，请参见阿里云百炼官方文档

## 使用示例

### 1. 文生图（T2I）

```bash
node "$SKILLS_ROOT/qwen-image/scripts/generate_image.js" \
  --prompt "一只可爱的橘色小猫坐在窗台上"
```

### 2. 图生图（I2I）

```bash
node "$SKILLS_ROOT/qwen-image/scripts/generate_image.js" \
  --prompt "保持主体不变，将背景改为海边日落" \
  --image "/path/to/input.jpg"
```

### 3. 组图生成

```bash
node "$SKILLS_ROOT/qwen-image/scripts/generate_image.js" \
  --prompt "生成一组共4张连贯插画，展现同一庭院四季变迁" \
  --n 4 \
  --output seasons.png
```

## 参数说明

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `--prompt` | 图片描述（必需） | — |
| `--image` | 参考图片路径或 URL | 无 |
| `--model` | 模型 ID | `qwen-image-2.0-pro` |
| `--size` | 图片分辨率 | `1024*1024` |
| `--n` | 生成数量 | 1 |
| `--output` | 输出文件路径 | `generated_image.png` |

### 可选模型

- `qwen-image-2.0-pro` — 推荐，综合质量最佳
- `qwen-image-2.0` — 标准版
- `wan2.7-image-pro` — Wan 2.7 专业版
- `wan2.7-image` — Wan 2.7 标准版

### 可选分辨率

`512*512`、`768*768`、`1024*1024`、`1024*1792`、`1792*1024`、`512*2048`、`2048*512`

## 获取 API Key

1. 访问 [阿里云百炼控制台](https://bailian.console.aliyun.com)
2. 创建 API Key
3. LobsterAI 会自动从 Qwen 服务商配置中读取，无需手动设置

## 参考资料

- 百炼图片生成 API 文档: https://help.aliyun.com/zh/model-studio/qwen-image-api
