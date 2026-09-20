#!/usr/bin/env node

/**
 * Qwen/Wan 图片生成脚本
 * 支持文本生成图片（T2I）、图片编辑（I2I）、组图生成
 * 使用阿里云百炼（DashScope）API，兼容 OpenAI 图片生成接口
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { URL } = require('url');

// ==================== 配置 ====================

// API 配置优先级：
// 1. NEWAPI (自定义 API)
// 2. ARK_API_KEY (火山引擎)
// 3. DASHSCOPE_API_KEY (阿里云百炼)
const NEWAPI_BASE_URL = process.env.NEWAPI_BASE_URL;
const NEWAPI_API_KEY = process.env.NEWAPI_API_KEY;
const ARK_API_KEY = process.env.ARK_API_KEY;
const DASHSCOPE_API_KEY = process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY;

let API_KEY, BASE_URL, API_TYPE;

if (NEWAPI_BASE_URL && NEWAPI_API_KEY) {
  // 使用 NEWAPI 配置
  API_KEY = NEWAPI_API_KEY;
  const baseUrl = NEWAPI_BASE_URL.replace(/\/+$/, ''); // 移除末尾斜杠
  // NewAPI 需要 /v1 前缀才能访问 API（否则会返回前端页面）
  BASE_URL = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
  API_TYPE = 'newapi';
} else if (ARK_API_KEY) {
  // 使用火山引擎
  API_KEY = ARK_API_KEY;
  BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
  API_TYPE = 'ark';
} else if (DASHSCOPE_API_KEY) {
  // 使用阿里云百炼
  API_KEY = DASHSCOPE_API_KEY;
  BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  API_TYPE = 'dashscope';
}

// 不同模型的默认尺寸配置
const MODEL_SIZE_CONFIG = {
  'gpt-image-2': '1024x1024',
  'doubao-seedream-5-0-260128': '2048x2048',
  'doubao-seedream-4-5-251128': '2048x2048',
  'qwen-image-2.0-pro': '1024x1024',
};

// 默认参数
const DEFAULT_MODEL = 'qwen-image-2.0-pro';
const DEFAULT_SIZE = MODEL_SIZE_CONFIG[DEFAULT_MODEL] || '1024x1024';

// ==================== 工具函数 ====================

function printError(message) {
  console.error(`错误: ${message}`);
}

function printInfo(message, noNewline = false) {
  if (noNewline) {
    process.stderr.write(message);
  } else {
    console.error(message);
  }
}

function validateConfig() {
  if (!API_KEY) {
    printError('未设置必要的 API 密钥配置');
    printInfo('');
    printInfo('='.repeat(70));
    printInfo('NextWork 支持以下 API 配置（按优先级）：');
    printInfo('');
    printInfo('1. NEWAPI (自定义 API):');
    printInfo(`   NEWAPI_BASE_URL: ${NEWAPI_BASE_URL ? '已设置' : '未设置'}`);
    printInfo(`   NEWAPI_API_KEY: ${NEWAPI_API_KEY ? '已设置' : '未设置'}`);
    printInfo('');
    printInfo('2. 火山引擎 (Volcengine):');
    printInfo(`   ARK_API_KEY: ${ARK_API_KEY ? '已设置' : '未设置'}`);
    printInfo('');
    printInfo('3. 阿里云百炼 (DashScope):');
    printInfo(`   DASHSCOPE_API_KEY: ${DASHSCOPE_API_KEY ? '已设置' : '未设置'}`);
    printInfo('');
    printInfo('NextWork 会自动从服务商配置中注入 API Key。');
    printInfo('如果遇到此错误，请在 NextWork 设置中添加并启用对应的服务商。');
    printInfo('='.repeat(70));
    printInfo('');
    return false;
  }
  return true;
}

// ==================== API 调用函数 ====================

function getMimeType(ext) {
  const extToMime = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
  };
  return extToMime[ext.toLowerCase()] || 'image/jpeg';
}

async function processImagePath(imagePath) {
  // HTTP/HTTPS URL，直接返回
  if (imagePath.startsWith('http://') || imagePath.startsWith('https://')) {
    return imagePath;
  }

  // data URL，直接返回
  if (imagePath.startsWith('data:')) {
    return imagePath;
  }

  // file:// 协议
  let filePath = imagePath;
  if (filePath.startsWith('file://')) {
    filePath = filePath.substring(7);
  }

  // 本地文件
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`图片文件不存在: ${absPath}`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`路径不是文件: ${absPath}`);
  }

  const ext = path.extname(absPath);
  const mimeType = getMimeType(ext);
  const imageData = fs.readFileSync(absPath);
  const base64Data = imageData.toString('base64');
  return `data:${mimeType};base64,${base64Data}`;
}

async function makeRequest(method, urlStr, headers, body = null) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(urlStr);
    const isHttps = urlObj.protocol === 'https:';
    const client = isHttps ? https : http;

    const options = {
      hostname: urlObj.hostname,
      path: urlObj.pathname + urlObj.search,
      method: method,
      headers: {
        'User-Agent': 'QwenImageGenerator/1.0',
        ...headers,
      },
      timeout: 180000,
    };

    const req = client.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(data), headers: res.headers });
        } catch (e) {
          resolve({ status: res.statusCode, data: data, headers: res.headers });
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('请求超时')); });
    if (body) { req.write(JSON.stringify(body)); }
    req.end();
  });
}

async function downloadFile(urlStr, outputPath) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(urlStr);
    const isHttps = urlObj.protocol === 'https:';
    const client = isHttps ? https : http;

    const options = {
      hostname: urlObj.hostname,
      path: urlObj.pathname + urlObj.search,
      method: 'GET',
      headers: { 'User-Agent': 'QwenImageGenerator/1.0' },
      timeout: 60000,
    };

    const req = client.request(options, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`下载失败 (HTTP ${res.statusCode})`));
        return;
      }

      const totalSize = parseInt(res.headers['content-length'] || '0', 10);
      let downloaded = 0;
      const dir = path.dirname(outputPath);
      if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); }

      const file = fs.createWriteStream(outputPath);
      res.on('data', (chunk) => {
        downloaded += chunk.length;
        if (totalSize > 0) {
          const percent = Math.floor((downloaded * 100) / totalSize);
          printInfo(`\r  进度: ${percent}%`, true);
        }
      });
      res.pipe(file);
      file.on('finish', () => { file.close(); printInfo(''); resolve(); });
      file.on('error', (err) => { fs.unlink(outputPath, () => {}); reject(err); });
    });

    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('下载超时')); });
    req.end();
  });
}

async function generateImage(prompt, imagePaths = null, options = {}) {
  const {
    model = DEFAULT_MODEL,
    n = 1,
  } = options;

  // 根据模型自动选择默认尺寸
  let { size } = options;
  if (!size) {
    size = MODEL_SIZE_CONFIG[model] || DEFAULT_SIZE;
  }

  const payload = {
    model,
    prompt,
    size,
    n,
    response_format: 'url',
  };

  // 添加参考图片
  if (imagePaths && imagePaths.length > 0) {
    if (imagePaths.length === 1) {
      payload.image = await processImagePath(imagePaths[0]);
    } else {
      payload.images = [];
      for (const img of imagePaths) {
        payload.images.push(await processImagePath(img));
      }
    }
  }

  printInfo('正在生成图片...');
  printInfo(`  模型: ${model}`);
  printInfo(`  尺寸: ${size}`);
  printInfo(`  数量: ${n}`);
  if (imagePaths?.length > 0) {
    printInfo(`  参考图片: ${imagePaths.length}张`);
  }
  printInfo('  (通常需要 20-60 秒，请稍候...)');
  printInfo('');
  printInfo('[DEBUG] API 配置:');
  printInfo(`  API_TYPE: ${API_TYPE}`);
  printInfo(`  BASE_URL: ${BASE_URL}`);
  printInfo(`  完整 URL: ${BASE_URL}/images/generations`);
  printInfo('');

  const response = await makeRequest(
    'POST',
    `${BASE_URL}/images/generations`,
    {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${API_KEY}`,
    },
    payload,
  );

  if (response.status !== 200) {
    let errorMsg = `HTTP ${response.status}`;
    if (typeof response.data === 'object' && response.data.error) {
      const errorDetail = response.data.error;
      errorMsg = typeof errorDetail === 'object'
        ? errorDetail.message || errorMsg
        : String(errorDetail);
    }
    if (response.status === 401) {
      throw new Error('认证失败：API Key 无效或已过期。请检查 Qwen 服务商配置。');
    } else if (response.status === 429) {
      throw new Error('请求过于频繁：已超过限流配额。请等待1分钟后重试。');
    } else {
      throw new Error(`生成失败：${errorMsg}`);
    }
  }

  return response.data;
}

// ==================== 主函数 ====================

async function main() {
  const args = process.argv.slice(2);
  const options = {
    prompt: null,
    image: [],
    model: DEFAULT_MODEL,
    size: DEFAULT_SIZE,
    n: 1,
    output: 'generated_image.png',
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.substring(2);
      if (key === 'h' || key === 'help') {
        printInfo('用法: node generate_image.js [选项]');
        printInfo('选项:');
        printInfo('  --prompt <文本>    图片描述（必需）');
        printInfo('  --image <路径>      参考图片（可多次使用）');
        printInfo('  --model <模型>      模型 ID（默认: qwen-image-2.0-pro）');
        printInfo('  --size <尺寸>       分辨率（默认: 1024*1024）');
        printInfo('  --n <数量>          生成数量（默认: 1）');
        printInfo('  --output <文件>     输出路径（默认: generated_image.png）');
        process.exit(0);
      } else if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        const value = args[++i];
        if (key === 'image') {
          options.image.push(value);
        } else if (key === 'n') {
          options.n = Math.min(Math.max(parseInt(value, 10), 1), 6);
        } else {
          options[key] = value;
        }
      }
    }
  }

  if (!options.prompt) {
    printError('缺少必需参数: --prompt <描述文字>');
    process.exit(1);
  }

  if (!validateConfig()) {
    process.exit(1);
  }

  try {
    printInfo('='.repeat(50));
    printInfo('Qwen/Wan 图片生成');
    printInfo('='.repeat(50));
    printInfo('');

    const result = await generateImage(
      options.prompt,
      options.image.length > 0 ? options.image : null,
      {
        model: options.model,
        size: options.size,
        n: options.n,
      },
    );

    const data = result.data || [];
    if (!data || data.length === 0) {
      throw new Error('API 返回格式错误：缺少 data');
    }

    printInfo('');
    const outputBase = path.parse(options.output);
    const stem = outputBase.name;
    const suffix = outputBase.ext || '.png';
    const parent = path.dirname(options.output) || '.';

    for (let i = 0; i < data.length; i++) {
      const imageUrl = data[i].url || data[i];
      if (!imageUrl) {
        printError(`图片 ${i + 1} 缺少 URL，跳过`);
        continue;
      }
      const outputPath = data.length === 1
        ? options.output
        : path.join(parent, `${stem}_${i + 1}${suffix}`);
      printInfo(`正在下载图片 ${i + 1}/${data.length}...`);
      await downloadFile(imageUrl, outputPath);
    }

    printInfo('');
    printInfo('='.repeat(50));
    printInfo(`✓ 生成成功！共 ${data.length} 张`);
    printInfo('='.repeat(50));
    console.log(`图片生成成功！共 ${data.length} 张`);
    console.log(`输出目录: ${path.resolve(parent)}`);
    if (result.usage) {
      console.log(`Token消耗: ${result.usage.total_tokens || 'N/A'}`);
    }
  } catch (e) {
    printInfo('');
    printInfo('='.repeat(50));
    printError(e.message);
    printInfo('='.repeat(50));
    process.exit(1);
  }
}

process.on('unhandledRejection', (err) => {
  printError(`未处理的错误: ${err.message}`);
  process.exit(1);
});

main();
