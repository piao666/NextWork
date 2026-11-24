import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';

// https://vitejs.dev/config/
// PORT lets tooling (e.g. browser preview) assign a free port; electron:dev
// pins 5180 via the --port CLI flag, which overrides server.port anyway.
const devPort = Number(process.env.PORT ?? '') || 5180;
const rendererTarget = 'es2022';
const katexVersion = process.env.npm_package_dependencies_katex?.replace(/^[~^]/, '') || '0.16.0';
const pdfJsAssetRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
const pdfJsPublicPath = '/pdfjs/';
const pdfJsAssetDirs = [
  { route: `${pdfJsPublicPath}cmaps/`, source: path.join(pdfJsAssetRoot, 'cmaps'), output: 'cmaps' },
  { route: `${pdfJsPublicPath}standard_fonts/`, source: path.join(pdfJsAssetRoot, 'standard_fonts'), output: 'standard_fonts' },
];
const devWatchIgnored = [
  '**/.git/**',
  '**/.worktrees/**',
  '**/node_modules/**',
  '**/dist/**',
  '**/dist-electron/**',
  '**/release/**',
  '**/build-tar/**',
  '**/vendor/**',
  '**/openclaw/**',
  '**/SKILLs/**/node_modules/**',
];

function servePdfJsAsset(
  reqUrl: string | undefined,
  res: import('http').ServerResponse,
  next: () => void,
): void {
  if (!reqUrl) {
    next();
    return;
  }

  const pathname = new URL(reqUrl, 'http://localhost').pathname;
  const assetDir = pdfJsAssetDirs.find(dir => pathname.startsWith(dir.route));
  if (!assetDir) {
    next();
    return;
  }

  const relativePath = decodeURIComponent(pathname.slice(assetDir.route.length));
  const assetPath = path.resolve(assetDir.source, relativePath);
  if (!assetPath.startsWith(assetDir.source + path.sep)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(assetPath) || !fs.statSync(assetPath).isFile()) {
    res.statusCode = 404;
    res.end('Not found');
    return;
  }

  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  fs.createReadStream(assetPath).pipe(res);
}

function pdfJsStaticAssetsPlugin(): Plugin {
  return {
    name: 'pdfjs-static-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        servePdfJsAsset(req.url, res, next);
      });
    },
    writeBundle(outputOptions) {
      const outputDir = outputOptions.dir || path.resolve(__dirname, 'dist');
      const targetRoot = path.resolve(outputDir, `.${pdfJsPublicPath}`);
      for (const assetDir of pdfJsAssetDirs) {
        const targetDir = path.join(targetRoot, assetDir.output);
        fs.rmSync(targetDir, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(targetDir), { recursive: true });
        fs.cpSync(assetDir.source, targetDir, { recursive: true });
      }
    },
  };
}

export default defineConfig(({ command }) => ({
  define: {
    // KaTeX ESM bundle references this compile-time constant.
    __VERSION__: JSON.stringify(katexVersion),
    'process.env.NEXTWORK_API_ENV': JSON.stringify(process.env.NEXTWORK_API_ENV || ''),
    'process.env.NEXTWORK_APP_PROFILE': JSON.stringify(process.env.NEXTWORK_APP_PROFILE || ''),
  },
  plugins: [
    react(),
    pdfJsStaticAssetsPlugin(),
    electron([
      {
        // 主进程入口文件
        entry: 'src/main/main.ts',
        vite: {
          build: {
            sourcemap: true,
            outDir: 'dist-electron',
            minify: false,
            ...(command === 'serve'
              ? { watch: { exclude: devWatchIgnored } }
              : {}),
            rollupOptions: {
              external: (id) => {
                // 0914 ASR 火山直连用 ws 库（原生 WebSocket 不支持自定义
                // headers），保持 external 走 node_modules 运行时加载。
                const staticExternals = ['better-sqlite3', 'discord.js', 'zlib-sync', '@discordjs/opus', 'bufferutil', 'utf-8-validate', 'node-nim', 'nim-web-sdk-ng', 'ws'];
                // 飞书扫码安装用彩色二维码，dist/utils/feishu-auth.js 是 CJS 且
                // 内含 "\033[40m" 这类八进制转义；rollup 按 ESM 严格模式解析会报
                // "Octal escape is not permitted in strict mode" 直接中断打包。
                // 该包在 dependencies 里，保持 external 运行时从 node_modules 加载。
                // 深路径 import（.../dist/utils/feishu-auth.js）经 resolve 后可能已
                // 变成绝对路径，故 additional 判一次 node_modules 路径片段。
                if (id.includes('@larksuite/openclaw-lark-tools')) return true;
                // qrcode-terminal 只由上面那个包在运行时 require，其 lib/main.js
                // 自身也含同样的八进制转义（vendor/QRCode 老代码），一并 external。
                if (id === 'qrcode-terminal' || id.includes('node_modules/qrcode-terminal/')) return true;
                if (staticExternals.includes(id)) return true;
                if (id === 'sharp' || id.startsWith('@img/')) {
                  // sharp 是原生模块（@img/sharp-win32-x64 等），不能被内联进
                  // bundle；与 better-sqlite3 同口径运行时从 node_modules 加载
                  // （asarUnpack 已含 node_modules/@img/**）。
                  return true;
                }
                return false;
              },
              output: {
                // Keep CJS format (default), but load via ESM loader.mjs
                inlineDynamicImports: true,
              },
            },
          },
        },
        onstart() {
          // Signal that the main process bundle is ready for electron to load.
          const readyPath = path.join(__dirname, 'dist-electron', '.electron-ready');
          fs.mkdirSync(path.dirname(readyPath), { recursive: true });
          fs.writeFileSync(readyPath, '');
        },
      },
      {
        // 预加载脚本入口文件
        entry: 'src/main/preload.ts',
        vite: {
          build: {
            sourcemap: true,
            outDir: 'dist-electron',
            minify: false,
            ...(command === 'serve'
              ? { watch: { exclude: devWatchIgnored } }
              : {}),
          },
        },
        onstart() {},
      },
      {
        // Sandboxed webview preload used only for browser annotations.
        entry: 'src/main/browserAnnotationPreload.ts',
        vite: {
          build: {
            sourcemap: true,
            outDir: 'dist-electron',
            minify: false,
          },
        },
        onstart() {},
      },
      {
        // 钉钉授权窗 preload：唯一用途是给 A轨扫码窗/B轨授权窗挂关闭按钮。
        entry: 'src/main/dingtalkAuthWindowPreload.ts',
        vite: {
          build: {
            sourcemap: true,
            outDir: 'dist-electron',
            minify: false,
          },
        },
        onstart() {},
      },
      {
        // 知识审计解析 worker（2026-11-24 冻死案）：把同步 XLSX/DOCX/HTML/CSV
        // 解析搬离主进程 event loop。自包含入口：解析依赖全部内联进本产物，
        // 运行时路径由 parseWorkerPool 按 dist-electron 布局探测。
        entry: 'src/main/libs/knowledgeAudit/parseWorker.ts',
        vite: {
          build: {
            sourcemap: true,
            outDir: 'dist-electron',
            minify: false,
          },
        },
        onstart() {},
      },
    ]),
    renderer(),
  ],
  base: process.env.NODE_ENV === 'development' ? '/' : './',
  worker: {
    format: 'es',
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, './src/shared'),
      '@': path.resolve(__dirname, './src/renderer'),
    },
  },
  build: {
    target: rendererTarget,
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        libraryThumbnail: path.resolve(__dirname, 'library-thumbnail.html'),
      },
    },
  },
  server: {
    port: devPort,
    strictPort: true,
    host: true,
    hmr: {
      port: devPort,
    },
    watch: {
      usePolling: false,
      // Avoid exhausting file watcher handles on generated/runtime dependency trees.
      ignored: devWatchIgnored,
    },
    headers: {
      'Cache-Control': 'no-store',
    },
  },
  optimizeDeps: {
    exclude: ['electron', '@larksuite/openclaw-lark-tools', '@larksuite/openclaw-lark'],
    esbuildOptions: {
      target: rendererTarget,
      define: {
        __VERSION__: JSON.stringify(katexVersion),
      },
    },
  },
  clearScreen: false,
}));
