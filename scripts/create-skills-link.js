const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const distElectron = path.join(projectRoot, 'dist-electron');
const skillsLink = path.join(distElectron, 'SKILLs');
const skillsTarget = path.join(projectRoot, 'SKILLs');

// 确保 dist-electron 目录存在
if (!fs.existsSync(distElectron)) {
  console.log('[create-skills-link] dist-electron does not exist, skipping');
  process.exit(0);
}

// 如果符号链接已存在，先删除
if (fs.existsSync(skillsLink)) {
  try {
    fs.rmSync(skillsLink, { recursive: true, force: true });
    console.log('[create-skills-link] Removed existing SKILLs link');
  } catch (error) {
    console.error('[create-skills-link] Failed to remove existing link:', error);
  }
}

// 创建符号链接（Windows 使用 junction）
try {
  fs.symlinkSync(skillsTarget, skillsLink, 'junction');
  console.log('[create-skills-link] Created junction: dist-electron/SKILLs -> SKILLs');
} catch (error) {
  console.error('[create-skills-link] Failed to create junction:', error);
  process.exit(1);
}
