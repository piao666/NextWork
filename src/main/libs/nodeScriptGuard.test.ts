import { describe, expect, test } from 'vitest';

import {
  argsProvideNodeScript,
  isNodeFamilyCommand,
  nodeLaunchMissingScript,
} from './nodeScriptGuard';

/**
 * [W1-2] 1111 现场「委屈」server（command=node, args=[]）产出的无主脚本 node
 * 进程把 STDIN 当 JS 求值、每轮 run prep 白等 30s。判定方向必须保守：
 * 误杀为零（认不全的选项宁可放行），空/纯选项 args 必判无脚本。
 */
describe('nodeScriptGuard (2026-11-11)', () => {
  describe('isNodeFamilyCommand', () => {
    test('裸命令与变体', () => {
      expect(isNodeFamilyCommand('node')).toBe(true);
      expect(isNodeFamilyCommand('Node')).toBe(true);
      expect(isNodeFamilyCommand('node.exe')).toBe(true);
      expect(isNodeFamilyCommand('node.cmd')).toBe(true);
    });

    test('绝对路径按 basename 判（system node 解析后的形态）', () => {
      expect(isNodeFamilyCommand('C:\\Program Files\\nodejs\\node.exe')).toBe(true);
      expect(isNodeFamilyCommand('/usr/local/bin/node')).toBe(true);
      expect(isNodeFamilyCommand('C:/Program Files/nodejs/node.exe')).toBe(true);
    });

    test('非 node 命令与形态陷阱', () => {
      expect(isNodeFamilyCommand('')).toBe(false);
      expect(isNodeFamilyCommand('python')).toBe(false);
      expect(isNodeFamilyCommand('NextWork Test.exe')).toBe(false);
      expect(isNodeFamilyCommand('some-node')).toBe(false);
      expect(isNodeFamilyCommand('npx')).toBe(false);
      expect(isNodeFamilyCommand('npm')).toBe(false);
    });
  });

  describe('argsProvideNodeScript', () => {
    test('空 args / 纯选项 args：无脚本（1111 现场「委屈」形态）', () => {
      expect(argsProvideNodeScript([])).toBe(false);
      expect(argsProvideNodeScript(['--inspect'])).toBe(false);
      // Electron-runtime 回退 + windowsHide 注入后的实际形态：
      // ['--require', 'C:\\...\\mcp-bridge-windows-hide-init.js']
      expect(argsProvideNodeScript(['--require', 'C:\\Users\\x\\mcp-bridge-windows-hide-init.js'])).toBe(false);
      expect(argsProvideNodeScript(['--max-old-space-size', '4096', '--inspect'])).toBe(false);
      expect(argsProvideNodeScript(['--opt=value'])).toBe(false);
    });

    test('有主脚本的合法形态', () => {
      expect(argsProvideNodeScript(['server.js'])).toBe(true);
      expect(argsProvideNodeScript(['server.js', '--port', '3000'])).toBe(true);
      expect(argsProvideNodeScript(['--max-old-space-size', '4096', 'server.js'])).toBe(true);
      expect(argsProvideNodeScript(['--require', 'dotenv/config', 'server.js'])).toBe(true);
      expect(argsProvideNodeScript(['--', 'server.js', '--flag-for-script'])).toBe(true);
      expect(argsProvideNodeScript(['-e', 'console.log(1)'])).toBe(true);
      expect(argsProvideNodeScript(['--eval', 'process.exit(0)'])).toBe(true);
    });

    test('[2026-11-11 复核补充] 自含程序源的单 token 形态不算无主脚本（实测 node --eval= 可运行）', () => {
      expect(argsProvideNodeScript(['--eval=console.log(42)'])).toBe(true);
      expect(argsProvideNodeScript(['--print=1+1'])).toBe(true);
      expect(nodeLaunchMissingScript('node', ['--eval=console.log(42)'])).toBe(false);
    });

    test('[2026-11-11 复核补充] 补齐的取值选项不吃脚本判定', () => {
      // --import/--env-file 等两 token 取值形态：值不是脚本，后面才是
      expect(argsProvideNodeScript(['--import', 'data:text/javascript,console.log(1)', 'server.js'])).toBe(true);
      expect(argsProvideNodeScript(['--env-file', '.env', 'server.js'])).toBe(true);
      expect(argsProvideNodeScript(['--env-file', '.env'])).toBe(false);
    });
  });

  describe('nodeLaunchMissingScript（组合判定）', () => {
    test('1111 现场形态：command=node 空 args → 判无主脚本', () => {
      expect(nodeLaunchMissingScript('node', [])).toBe(true);
      expect(nodeLaunchMissingScript('node', ['--require', 'x.js'])).toBe(true);
    });

    test('合法 server 不误杀', () => {
      expect(nodeLaunchMissingScript('node', ['server.js'])).toBe(false);
      expect(nodeLaunchMissingScript('node', ['-e', 'code'])).toBe(false);
      expect(nodeLaunchMissingScript('C:\\Program Files\\nodejs\\node.exe', ['dist/index.js'])).toBe(false);
    });

    test('非 node 命令不归此守卫管（python 空参数等是另一类问题）', () => {
      expect(nodeLaunchMissingScript('python', [])).toBe(false);
      expect(nodeLaunchMissingScript('uvx', ['some-mcp-server'])).toBe(false);
    });
  });
});
