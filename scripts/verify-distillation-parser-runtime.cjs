'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const PARSER_DEPENDENCIES = ['cheerio', 'jszip', 'xlsx', 'word-extractor', 'pdfjs-dist'];
const PDF_RESOURCES = [
  ...['UniGB-UCS2-H', 'Adobe-GB1-UCS2', 'UniCNS-UCS2-H', 'Adobe-CNS1-UCS2',
    'UniJIS-UCS2-H', 'Adobe-Japan1-UCS2', 'UniKS-UCS2-H', 'Adobe-Korea1-UCS2']
    .map(name => `cmaps/${name}.bcmap`),
  ...['FoxitDingbats', 'FoxitFixed', 'FoxitFixedBold', 'FoxitFixedBoldItalic', 'FoxitFixedItalic',
    'FoxitSerif', 'FoxitSerifBold', 'FoxitSerifBoldItalic', 'FoxitSerifItalic', 'FoxitSymbol']
    .map(name => `standard_fonts/${name}.pfb`),
  ...['Regular', 'Bold', 'Italic', 'BoldItalic'].map(style => `standard_fonts/LiberationSans-${style}.ttf`),
];

function probeParserRuntime(appRoot) {
  const root = path.resolve(appRoot);
  const allowedRoots = [root];
  if (root.endsWith('.asar')) allowedRoots.push(`${root}.unpacked`);
  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...args) {
    const resolved = originalResolve.call(this, request, ...args);
    if (path.isAbsolute(resolved) && !allowedRoots.some(allowed => {
      const relative = path.relative(allowed, resolved);
      return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
    })) {
      throw new Error(`Parser dependency resolved outside the application: ${request} -> ${resolved}`);
    }
    return resolved;
  };
  try {
    const appRequire = Module.createRequire(path.join(root, 'package.json'));
    const manifest = appRequire('./package.json');
    for (const dependency of PARSER_DEPENDENCIES) {
      if (!manifest.dependencies?.[dependency]) {
        throw new Error(`Parser dependency must be declared in dependencies: ${dependency}`);
      }
      appRequire.resolve(dependency);
    }
    const parserRoot = path.join(root, 'dist-electron', 'main', 'agentDistillation');
    if (!fs.statSync(path.join(parserRoot, 'parserWorker.js')).isFile()) {
      throw new Error('Missing compiled parserWorker.js');
    }
    const knowledgeAuditParserWorker = path.join(
      root, 'dist-electron', 'main', 'libs', 'knowledgeAudit', 'localDocumentParserWorker.js',
    );
    if (!fs.statSync(knowledgeAuditParserWorker).isFile()) {
      throw new Error('Missing compiled localDocumentParserWorker.js');
    }
    appRequire(path.join(parserRoot, 'documentParser.js'));
    appRequire('@napi-rs/canvas');
    appRequire(path.join(parserRoot, 'legacyWordParser.js'));
    appRequire.resolve('pdfjs-dist/legacy/build/pdf.mjs');
    appRequire.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
    for (const resource of PDF_RESOURCES) {
      const resourcePath = appRequire.resolve(`pdfjs-dist/${resource}`);
      if (!fs.readFileSync(resourcePath).length) {
        throw new Error(`Empty PDF parser resource: ${resource}`);
      }
    }
  } finally {
    Module._resolveFilename = originalResolve;
  }
}

function verifyParserRuntime(appRoot) {
  const electron = process.versions.electron ? process.execPath : require('electron');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.ELECTRON_NO_ASAR;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const result = spawnSync(electron, [__filename, '--probe', path.resolve(appRoot)], {
    cwd: os.tmpdir(), env, encoding: 'utf8', windowsHide: true,
    timeout: 30000, maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `[DistillationPackaging] Parser runtime check failed: ${appRoot}\n`
      + (result.error?.message || result.stderr || result.stdout || `Exit status: ${result.status}`)
      + '\nRun npm ci in the build checkout, compile Electron again, and rebuild. Do not distribute this package.',
    );
  }
  console.log(`[DistillationPackaging] Verified parser runtime: ${appRoot}`);
}

if (require.main === module) {
  try {
    if (process.argv[2] === '--probe') probeParserRuntime(process.argv[3]);
    else verifyParserRuntime(process.argv[2] || path.join(__dirname, '..'));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

module.exports = { PARSER_DEPENDENCIES, PDF_RESOURCES, verifyParserRuntime };
