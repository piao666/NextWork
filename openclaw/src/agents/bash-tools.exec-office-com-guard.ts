/**
 * 硬闸门：禁止对 Office 单实例 COM 服务器调用 Quit()（2026-11-18 客户实测事故）。
 *
 * 现场：客户机打开着 PowerPoint 编辑演示文稿，模型为了导出预览图执行
 *
 *   $ppt = New-Object -ComObject PowerPoint.Application
 *   $pres = $ppt.Presentations.Open("...out.pptx", $true, $false, $false)
 *   $pres.Export($outdir, "PNG", 1600, 900)
 *   $pres.Close()
 *   $ppt.Quit()
 *
 * Windows 上 PowerPoint / Word / Excel / Outlook 是**单实例 COM 服务器**：
 * 用户已经打开该应用时，`New-Object -ComObject ...Application` 不会新建进程，
 * 而是附着到用户正在使用的那个实例；随后的 `Application.Quit()` 退出的是
 * **用户的应用本身**——她正在编辑的 PPT 连同未保存内容一起被关掉。客户的原话
 * 是「客户端再运行任务的时候，每次都把人家本地打开的 PPT 关闭了」。
 *
 * 纯提示词约束守不住：模型在「PowerPoint COM 能导 PNG」这条有效经验上直接写出
 * 了 Quit()，技能文档里也没有任何杀进程/关应用的表述可删。所以在命令真正执行
 * 前加闸：**同时**命中「创建 Office COM 对象」和「.Quit(」才拒绝。
 *
 * 放行边界（都是有意的）：
 * - 只用 GetActiveObject 探测已有实例、只 Close 自己打开的文档：不含 Quit，放行。
 * - 只创建 COM 但不退出（含本机 calendar.ps1 这类只读 Outlook 的技能）：放行。
 * - 单独出现 `.Quit(`（邮件连接池、非 COM 场景）：没有 Office COM 创建，放行。
 */
import type { ExecToolDetails } from "./bash-tools.exec-types.js";
import type { AgentToolResult } from "./runtime/index.js";

/** 逃生门：仅本地诊断用，置 1 时闸门放行。产品流程不依赖它。 */
const BYPASS_ENV = "OPENCLAW_ALLOW_OFFICE_COM_QUIT";

/**
 * 会被 Quit() 一起带走的应用。四者都是单实例 COM 服务器，附着用户实例后
 * Quit 关的是用户的应用窗口，而不是脚本自己的实例。
 */
const OFFICE_APPLICATION_RE = /(PowerPoint|Word|Excel|Outlook)\.Application/iu;

/** 创建 COM 对象的三种常见写法（PowerShell / .NET / 旧 VBScript 风格）。 */
const COM_CREATION_RE = /-ComObject|GetTypeFromProgID|CreateObject\s*\(/iu;

/** 退出整个应用；`$app.Quit()`、`$app.Quit` 不加括号也算。 */
const APPLICATION_QUIT_RE = /\.Quit\b/iu;

/**
 * 判断一条待执行命令是否会对 Office 单实例 COM 服务器调用 Quit()。
 * 命中时返回被操作的应用名，供拒绝文案指明现场。
 */
export function findOfficeComQuitCommand(command: string): { application: string } | null {
  const applicationMatch = OFFICE_APPLICATION_RE.exec(command);
  if (!applicationMatch) {
    return null;
  }
  if (!COM_CREATION_RE.test(command)) {
    return null;
  }
  if (!APPLICATION_QUIT_RE.test(command)) {
    return null;
  }
  const application = applicationMatch[1];
  if (!application) {
    return null;
  }
  return { application };
}

/** 构造被拦时的工具结果，形状对齐钉钉闸与 gateway 审批拒绝的结果。 */
export function buildOfficeComQuitDeniedResult(params: {
  command: string;
  application: string;
  cwd: string;
}): AgentToolResult<ExecToolDetails> {
  const text = [
    `Exec blocked: 禁止对 Office 单实例 COM 服务器调用 Quit()（命中：${params.application}.Application + Quit）。`,
    `被拦命令：${params.command}`,
    "",
    "原因：Windows 上 PowerPoint / Word / Excel / Outlook 是单实例 COM 服务器。用户已经打开该应用时，" +
      "New-Object -ComObject 会附着到用户正在使用的实例，Application.Quit() 关闭的是用户的应用窗口，" +
      "用户正在编辑的文档和未保存内容会一起丢失。",
    "",
    "请改用下列方式之一：",
    "1. 处理 pptx / docx / xlsx 文件内容：python-pptx / python-docx / openpyxl（Node 侧用 docx-js / pptxgenjs），不需要打开 Office。",
    "2. 把 HTML 渲染成图片或 PDF：用 Edge headless，例如",
    '   & "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --headless --disable-gpu --screenshot="out.png" --window-size=1240,1754 "file:///<绝对路径>/page.html"',
    "3. 确实必须用 COM 时：只调用 Presentation.Close() / Document.Close() 关闭自己打开的文档，" +
      "**绝不调用 Application.Quit()**；先用 [Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application') " +
      "探测是否已有用户实例，有实例时只操作自己打开的那份文档。",
    `本地诊断逃生门：设置 ${BYPASS_ENV}=1 可临时放行，产品流程不要依赖。`,
  ].join("\n");
  return {
    content: [{ type: "text", text }],
    details: {
      status: "failed",
      exitCode: null,
      durationMs: 0,
      aggregated: text,
      timedOut: false,
      cwd: params.cwd,
    },
  };
}

/** 命中且未开逃生门时返回拒绝结果，否则返回 undefined（继续正常执行）。 */
export function resolveOfficeComQuitDenial(params: {
  command: string;
  cwd: string;
  allowBypass?: boolean;
}): AgentToolResult<ExecToolDetails> | undefined {
  const hit = findOfficeComQuitCommand(params.command);
  if (!hit) {
    return undefined;
  }
  if (params.allowBypass !== false && process.env[BYPASS_ENV] === "1") {
    return undefined;
  }
  return buildOfficeComQuitDeniedResult({
    command: params.command,
    application: hit.application,
    cwd: params.cwd,
  });
}