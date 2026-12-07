import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 守卫：dingtalkDwsInstall.ts 里内嵌的 PowerShell 脚本必须是纯 ASCII。
 *
 * 事故（2026-12-02）：给授权确认窗的抬升脚本加置顶功能时，在脚本里写了中文注释。
 * 脚本由主进程以 writeFileSync(path, body, 'utf8') 落盘（无 BOM），而 Windows
 * PowerShell 5.1 读取无 BOM 的 .ps1 时按系统 ANSI 代码页（中文系统是 GBK）解析——
 * UTF-8 的中文字节被读成乱码，一旦里面出现引号之类的字符，here-string 就被破坏，
 * Add-Type 编译失败，脚本直接退出。结果是：置顶功能在源码里看起来一切正常，
 * 抬升日志里 topmost= 却总是空的，确认窗始终没有置顶。
 *
 * 当时的排查教训：用「把脚本提取成另一个文件再执行」的方式验证是通过的，
 * 因为那条路径没复现真实的落盘 + 读取过程。所以这条约束用测试直接守住源码。
 *
 * 不解析、不执行，只做字节级检查：快，且不依赖 PowerShell。
 */
const SOURCE_PATH = path.resolve(__dirname, 'dingtalkDwsInstall.ts');

const source = readFileSync(SOURCE_PATH, 'utf8');

/** 取出 `const NAME = String.raw\`…\`;` 的脚本正文；找不到时让测试直接失败。 */
const extractRawScript = (name: string): string => {
  const match = new RegExp(`const ${name} = String\\.raw\`([\\s\\S]*?)\`;`).exec(source);
  if (!match) {
    throw new Error(`未找到脚本常量 ${name}——如果它被改名或移走，请同步更新本测试`);
  }
  return match[1];
};

const nonAsciiLines = (script: string): string[] =>
  script
    .split('\n')
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => /[^\x00-\x7F]/.test(line))
    .map(({ line, number }) => `第 ${number} 行: ${line.trim().slice(0, 80)}`);

describe('dingtalkDwsInstall 内嵌 PowerShell 脚本', () => {
  it('授权确认窗抬升脚本是纯 ASCII', () => {
    const script = extractRawScript('DWS_WINDOW_RAISE_PS1');
    expect(nonAsciiLines(script)).toEqual([]);
  });

  it('取消置顶的内联脚本是纯 ASCII', () => {
    // releaseDwsAuthConfirmWindows 里的那段：同样以 -Command 方式交给 PowerShell 5.1。
    const script = extractRawScript('ps');
    expect(nonAsciiLines(script)).toEqual([]);
  });

  it('抬升脚本确实包含置顶与取消置顶（防止被误删后退回只抬一次前台）', () => {
    const script = extractRawScript('DWS_WINDOW_RAISE_PS1');
    // 置顶：确认窗被模态授权窗盖住的问题靠它解决。
    expect(script).toContain('[WinRaise]::SetTopmost($h, $true)');
    // 脚本自然退出时取消置顶；主进程 stop() 的取消在 releaseDwsAuthConfirmWindows 里。
    expect(script).toContain('[WinRaise]::SetTopmost([IntPtr]$h, $false)');
    // 置顶结果必须落进日志：这条字段为空就说明置顶那一步没执行到（2026-12-02 就是这样
    // 发现脚本根本没跑起来的）。
    expect(script).toContain("'RAISED hwnd=' + $h + ' SetTopmost returned=' + $topmost");
    // 诊断信息：窗口位置/大小/样式、层叠顺序、置顶后的跟踪。排查「置顶了却看不到」靠这些。
    expect(script).toContain('[WinRaise]::Describe($h)');
    expect(script).toContain('[WinRaise]::ZOrder($h)');
    expect(script).toContain("'TRACK hwnd='");
  });

  it('按进程排除自家窗口（授权窗加载钉钉页后标题也含 DingTalk-Workspace）', () => {
    const script = extractRawScript('DWS_WINDOW_RAISE_PS1');
    // 2026-12-02 实测：授权窗里的钉钉登录页把窗口标题改成了「DingTalk-Workspace - 钉钉统一身份认证」，
    // 只按标题匹配抬的是我们自己的 976x728 授权窗，真正的确认窗从没被碰到。
    // 排除列表以逗号分隔的字符串传给 C#：PowerShell 5.1 无法把数组转成 UInt32[] 参数。
    expect(script).toContain('param([int]$TimeoutSec = 300, [string]$ExcludePids');
    expect(script).toContain('[WinRaise]::Collect(\'DingTalk-Workspace\', $excludePids, $DingTalkPids)');
    expect(script).toContain('static bool IsExcluded(uint pid, string excludePids)');
    // 被跳过的自家窗口要留痕，否则「又抬错窗口」时无从发现。
    expect(script).toContain("'SKIP (own window, not raised): '");
  });

  it('主进程把应用自身的进程号传给脚本', () => {
    expect(source).toContain('const excludePids = [process.pid, ...ownChildProcessPids()]');
    expect(source).toContain("'-ExcludePids',");
    expect(source).toContain("'-DingTalkPids',");
  });

  it('确认窗按「钉钉进程 + Qt 工具窗类名 + 400x500」识别，不只按标题', () => {
    // 2026-12-02 实测：这台机器上的钉钉，确认窗标题只叫「DingTalk」（和主窗口同名），
    // 不是文档里写的 DingTalk-Workspace。只按标题找，永远找不到真正的确认窗。
    const script = extractRawScript('DWS_WINDOW_RAISE_PS1');
    expect(script).toContain('static bool IsConfirmWindow(IntPtr h, string part, uint pid, string dingtalkPids)');
    expect(script).toContain('static bool IsDingTalkProcess(uint pid, string dingtalkPids)');
    expect(script).toContain('c.ToString().StartsWith("Qt")');
    expect(script).toContain('(r.R - r.L == 400) && (r.B - r.T == 500)');
  });

  it('读取窗口类名/标题的声明必须带 CharSet.Unicode', () => {
    // GetClassNameW / GetWindowText 是 UTF-16 入口。声明里不写 CharSet.Unicode 时，.NET 按
    // 单字节 ANSI 填充 StringBuilder，类名只剩第一个字符（"Q" 而不是 "Qt51511QWindowToolSaveBits"），
    // 识别条件 StartsWith("Qt") 永远不成立。2026-12-02 就是这个原因导致确认窗一个都认不出来，
    // 而且不报错、不留痕，只能靠把中间值打印出来才发现。
    for (const name of extractRawScript('DWS_WINDOW_RAISE_PS1').match(/DllImport\("user32\.dll"[^\]]*\]\s*public static extern int Get(?:ClassNameW|WindowText)\([^\n]*/g) ?? []) {
      expect(name).toContain('CharSet=CharSet.Unicode');
    }
    const raiser = extractRawScript('DWS_WINDOW_RAISE_PS1');
    expect(raiser).toMatch(/CharSet=CharSet\.Unicode\)\]\s*public static extern int GetClassNameW\(/);
    expect(raiser).toMatch(/CharSet=CharSet\.Unicode\)\]\s*public static extern int GetWindowText\(/);
    // 取消置顶那段内联脚本用的是同一套识别条件，必须一起守住。
    const release = extractRawScript('ps');
    expect(release).toMatch(/CharSet=CharSet\.Unicode\)\]\s*public static extern int GetClassNameW\(/);
    expect(release).toMatch(/CharSet=CharSet\.Unicode\)\]\s*public static extern int GetWindowText\(/);
  });
});
