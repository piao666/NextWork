#!/usr/bin/env node

/**
 * 图片生成脚本 - 返回URL版本（优化性能）
 * 优先使用 doubao-seedream-5-0-260128 模型
 * 支持文本生成图片（T2I）、图片编辑（I2I）
 * 返回图片URL而不是下载，避免超时
 */

const https = require('https');
const http = require('http');
const { URL } = require('url');
const fs = require('fs');
const path = require('path');

// ==================== 配置 ====================

const NEWAPI_BASE_URL = process.env.NEWAPI_BASE_URL;
const NEWAPI_API_KEY = process.env.NEWAPI_API_KEY;
const DASHSCOPE_API_KEY = process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY;
const ARK_API_KEY = process.env.ARK_API_KEY; // 火山引擎 API Key
const NEWAPI_IMAGE_ENDPOINT = process.env.NEWAPI_IMAGE_ENDPOINT || '/images/generations';

// 默认模型优先级列表
const DEFAULT_MODELS = [
  'gpt-image-2',
  'doubao-seedream-5-0-260128',
  'doubao-seedream-4-5-251128',
  'qwen-image-2.0-pro',
];

// 不同模型的默认尺寸配置（16:9 比例的最大分辨率）
const MODEL_SIZE_CONFIG = {
  'gpt-image-2': '1792x1008',
  'doubao-seedream-5-0-260128': '3840x2160',
  'doubao-seedream-4-5-251128': '3840x2160',
  'qwen-image-2.0-pro': '1792x1008',
};

const DEFAULT_SIZE = '1792x1008';

// 判断使用哪个API配置
const USE_NEWAPI = !!(NEWAPI_BASE_URL && NEWAPI_API_KEY);
const USE_ARK = !!(ARK_API_KEY && !USE_NEWAPI);
const API_KEY = NEWAPI_API_KEY || ARK_API_KEY || DASHSCOPE_API_KEY || '';

let BASE_URL;
if (USE_NEWAPI) {
  const baseUrl = NEWAPI_BASE_URL.replace(/\/+$/, '');
  BASE_URL = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
} else if (USE_ARK) {
  BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
} else {
  BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
}

// ==================== 工具函数 ====================

function printError(message) {
  console.error(`错误: ${message}`);
}

async function downloadFile(urlStr, outputPath) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(urlStr);
    const isHttps = urlObj.protocol === 'https:';
    const client = isHttps ? https : http;

    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      method: 'GET',
      headers: { 'User-Agent': 'ImageGenerator/2.0' },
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
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
      } catch (err) {
        reject(new Error(`无法创建目录 ${dir}: ${err.message}`));
        return;
      }

      const file = fs.createWriteStream(outputPath);
      res.on('data', (chunk) => {
        downloaded += chunk.length;
      });
      res.pipe(file);
      file.on('finish', () => { file.close(); printInfo(''); resolve(); });
      file.on('error', (err) => {
        fs.unlink(outputPath, () => {});
        reject(new Error(`文件写入失败: ${err.message}`));
      });
    });

    req.on('error', (err) => {
      let friendlyMessage = err.message;

      if (err.code === 'ECONNREFUSED') {
        friendlyMessage = '图片下载失败：网络连接被拒绝，请检查网络连接后重试';
      } else if (err.code === 'ENOTFOUND') {
        friendlyMessage = '图片下载失败：无法连接到服务器，请检查网络连接后重试';
      } else if (err.code === 'ETIMEDOUT' || err.code === 'ESOCKETTIMEDOUT') {
        friendlyMessage = '图片下载失败：网络请求超时，请稍后重试';
      } else if (err.code === 'ECONNRESET') {
        friendlyMessage = '图片下载失败：网络连接中断，请重试';
      } else {
        friendlyMessage = `图片下载失败：${err.message}，请检查网络连接后重试`;
      }

      reject(new Error(friendlyMessage));
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('图片下载超时，请检查网络连接后重试'));
    });
    req.end();
  });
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
    printError('未设置 API Key');
    printInfo('');
    printInfo('='.repeat(70));
    printInfo('请配置以下环境变量之一：');
    printInfo('  1. NEWAPI_BASE_URL + NEWAPI_API_KEY（自定义API，推荐）');
    printInfo('  2. ARK_API_KEY（火山引擎豆包模型）');
    printInfo('  3. DASHSCOPE_API_KEY 或 QWEN_API_KEY（阿里云百炼）');
    printInfo('');
    printInfo('当前环境变量状态：');
    printInfo(`  NEWAPI_BASE_URL: ${NEWAPI_BASE_URL ? '已设置' : '未设置'}`);
    printInfo(`  NEWAPI_API_KEY: ${NEWAPI_API_KEY ? '已设置' : '未设置'}`);
    printInfo(`  ARK_API_KEY: ${ARK_API_KEY ? '已设置' : '未设置'}`);
    printInfo(`  DASHSCOPE_API_KEY: ${DASHSCOPE_API_KEY ? '已设置' : '未设置'}`);
    printInfo('');
    printInfo('NextWork 会自动从服务商配置中注入 API Key。');
    printInfo('如果遇到此错误，请在 NextWork 设置中添加并启用对应的服务商。');
    printInfo('='.repeat(70));
    printInfo('');
    return false;
  }

  if (USE_NEWAPI) {
    printInfo(`使用 NEWAPI 配置: ${BASE_URL}`);
  } else if (USE_ARK) {
    printInfo(`使用火山引擎 ARK API: ${BASE_URL}`);
  } else {
    printInfo(`使用阿里云百炼 API: ${BASE_URL}`);
  }

  return true;
}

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
  if (imagePath.startsWith('http://') || imagePath.startsWith('https://')) {
    return imagePath;
  }
  if (imagePath.startsWith('data:')) {
    return imagePath;
  }

  let filePath = imagePath;
  if (filePath.startsWith('file://')) {
    filePath = filePath.substring(7);
  }

  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`图片文件不存在: ${absPath}`);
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
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      method: method,
      headers: {
        'User-Agent': 'ImageGenerator/2.0',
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

    req.on('error', (err) => {
      let friendlyMessage = err.message;

      if (err.code === 'ECONNREFUSED') {
        friendlyMessage = '网络连接被拒绝，请检查网络连接后重试';
      } else if (err.code === 'ENOTFOUND') {
        friendlyMessage = '无法连接到服务器，请检查网络连接后重试';
      } else if (err.code === 'ETIMEDOUT' || err.code === 'ESOCKETTIMEDOUT') {
        friendlyMessage = '网络请求超时，请稍后重试';
      } else if (err.code === 'ECONNRESET') {
        friendlyMessage = '网络连接中断，请重试';
      } else if (err.message.includes('timeout')) {
        friendlyMessage = '网络请求超时，请稍后重试';
      } else if (err.message.includes('network')) {
        friendlyMessage = '网络错误，请检查网络连接后重试';
      }

      reject(new Error(friendlyMessage));
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('网络请求超时，请稍后重试'));
    });
    if (body) { req.write(JSON.stringify(body)); }
    req.end();
  });
}

async function generateImage(prompt, imagePaths = null, options = {}) {
  const {
    models = DEFAULT_MODELS,
    size = DEFAULT_SIZE,
    n = 1,
  } = options;

  const userSpecifiedSize = options.size && options.size !== DEFAULT_SIZE;

  for (let i = 0; i < models.length; i++) {
    const currentModel = models[i];

    let finalSize;
    if (currentModel.includes('doubao')) {
      let doubaoSize = size;
      const sizeMatch = doubaoSize.match(/^(\d+)[x*](\d+)$/);
      if (sizeMatch) {
        const width = parseInt(sizeMatch[1], 10);
        const height = parseInt(sizeMatch[2], 10);
        const pixels = width * height;

        const MIN_PIXELS_DOUBAO = 3686400;
        if (pixels < MIN_PIXELS_DOUBAO) {
          printInfo(`检测到尺寸 ${doubaoSize} (${pixels} 像素) 不满足豆包模型要求（至少 ${MIN_PIXELS_DOUBAO} 像素），自动升级到 2048x2048`);
          doubaoSize = '2048x2048';
        }
      }
      finalSize = doubaoSize.replace('*', 'x');
    } else if (userSpecifiedSize) {
      finalSize = size;
    } else if (MODEL_SIZE_CONFIG[currentModel]) {
      finalSize = MODEL_SIZE_CONFIG[currentModel];
    } else {
      finalSize = size;
    }

    const payload = {
      model: currentModel,
      prompt,
      size: finalSize,
      n,
      response_format: 'url',
    };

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

    printInfo(`正在生成图片... 模型: ${payload.model}，尺寸: ${payload.size}`);

    try {
      const response = await makeRequest(
        'POST',
        `${BASE_URL}${NEWAPI_IMAGE_ENDPOINT}`,
        {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${API_KEY}`,
        },
        payload,
      );

      if (response.status === 200) {
        printInfo(`✓ 模型 ${currentModel} 生成成功`);
        return { ...response.data, actualModel: currentModel };
      }

      if (i < models.length - 1) {
        let errorDetail = '';
        if (typeof response.data === 'object' && response.data.error) {
          const err = response.data.error;
          errorDetail = typeof err === 'object' ? (err.message || JSON.stringify(err)) : String(err);
        }
        printInfo(`✗ 模型 ${currentModel} 失败 (HTTP ${response.status}${errorDetail ? ': ' + errorDetail : ''})，尝试 ${models[i + 1]}...`);
        continue;
      }

      let errorMsg = `HTTP ${response.status}`;
      if (typeof response.data === 'object' && response.data.error) {
        const errorDetail = response.data.error;
        errorMsg = typeof errorDetail === 'object'
          ? errorDetail.message || errorMsg
          : String(errorDetail);
      }
      throw new Error(`生成失败：${errorMsg}`);
    } catch (error) {
      const isNetworkError = error.message.includes('网络') ||
        error.message.includes('连接') ||
        error.message.includes('超时') ||
        error.message.includes('ECONNREFUSED') ||
        error.message.includes('ENOTFOUND') ||
        error.message.includes('ETIMEDOUT') ||
        error.message.includes('ECONNRESET');

      if (isNetworkError) {
        if (i === 0 && models.length > 1) {
          printInfo(`✗ 模型 ${currentModel} 网络错误，尝试 ${models[1]}...`);
          continue;
        }
        printInfo(`✗ 模型 ${currentModel} 网络错误`);
        throw new Error('网络连接中断，请检查网络后重试');
      }

      if (i < models.length - 1) {
        printInfo(`✗ 模型 ${currentModel} 出错 (${error.message})，尝试 ${models[i + 1]}...`);
        continue;
      }
      throw error;
    }
  }
}

// ==================== 主函数 ====================

async function main() {
  const args = process.argv.slice(2);
  const options = {
    prompt: null,
    image: [],
    model: null,
    size: DEFAULT_SIZE,
    n: 1,
    output: null,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.substring(2);
      if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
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
    printError('缺少必需参数: --prompt');
    process.exit(1);
  }

  if (!validateConfig()) {
    process.exit(1);
  }

  try {
    const models = options.model ? [options.model, ...DEFAULT_MODELS] : DEFAULT_MODELS;

    const result = await generateImage(
      options.prompt,
      options.image.length > 0 ? options.image : null,
      {
        models,
        size: options.size,
        n: options.n,
      },
    );

    const data = result.data || [];
    if (!data || data.length === 0) {
      throw new Error('API 返回格式错误：缺少 data');
    }

    if (options.output) {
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
        await downloadFile(imageUrl, outputPath);
        printInfo(`✓ 已保存: ${outputPath}`);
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
    } else {
      const images = [];
      for (let i = 0; i < data.length; i++) {
        const imageUrl = data[i].url || data[i];
        if (!imageUrl) {
          printError(`图片 ${i + 1} 缺少 URL，跳过`);
          continue;
        }
        images.push({
          url: imageUrl,
          mimeType: 'image/png',
          size: MODEL_SIZE_CONFIG[result.actualModel] || '1024x1024',
        });
      }

      console.log(JSON.stringify({
        success: true,
        images,
        count: images.length,
        model: result.actualModel || result.model || models[0],
      }));
    }

  } catch (e) {
    printError(e.message);
    if (options.output) {
      printInfo('');
      printInfo('='.repeat(50));
      printError(e.message);
      printInfo('='.repeat(50));
      process.exit(1);
    } else {
      console.log(JSON.stringify({
        success: false,
        error: e.message,
      }));
      process.exit(1);
    }
  }
}

process.on('unhandledRejection', (err) => {
  printError(`未处理的错误: ${err.message}`);
  console.log(JSON.stringify({
    success: false,
    error: err.message,
  }));
  process.exit(1);
});

main();
