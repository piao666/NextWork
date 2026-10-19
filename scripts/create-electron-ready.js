const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const readyPath = path.join(projectRoot, 'dist-electron', '.electron-ready');

// 确保 dist-electron 目录存在
fs.mkdirSync(path.dirname(readyPath), { recursive: true });

// 创建 .electron-ready 文件
fs.writeFileSync(readyPath, '');

console.log('[create-electron-ready] Created .electron-ready file');
