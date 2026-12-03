import { afterEach, describe, expect, it } from "vitest";
import {
  buildOfficeComQuitDeniedResult,
  findOfficeComQuitCommand,
  resolveOfficeComQuitDenial,
} from "./bash-tools.exec-office-com-guard.js";

const BYPASS_ENV = "OPENCLAW_ALLOW_OFFICE_COM_QUIT";

/** 2026-11-18 客户机上的真实命令（原本会关掉用户正在编辑的 PPT）。 */
const INCIDENT_COMMAND = [
  "$ppt = New-Object -ComObject PowerPoint.Application",
  '$pres = $ppt.Presentations.Open("D:\\work\\out.pptx", $true, $false, $false)',
  '$pres.Export("D:\\work\\preview", "PNG", 1600, 900)',
  "$pres.Close()",
  "$ppt.Quit()",
].join("\n");

afterEach(() => {
  delete process.env[BYPASS_ENV];
});

describe("findOfficeComQuitCommand", () => {
  it("catches the incident command that closed the user's PowerPoint", () => {
    expect(findOfficeComQuitCommand(INCIDENT_COMMAND)).toEqual({ application: "PowerPoint" });
  });

  it("catches Quit inside finally blocks", () => {
    const command =
      "$p=New-Object -ComObject PowerPoint.Application; try { $pres=$p.Presentations.Open('a.pptx',$true,$false,$false); $pres.Close() } finally { $p.Quit() }";
    expect(findOfficeComQuitCommand(command)).toEqual({ application: "PowerPoint" });
  });

  it.each(["Word", "Excel", "Outlook"])("catches %s.Application + Quit", (application) => {
    const command = `$app = New-Object -ComObject ${application}.Application; $app.Quit()`;
    expect(findOfficeComQuitCommand(command)).toEqual({ application });
  });

  // 2026-12-03 扩展①：WPS 三件套（本机渲染/重算大量走 WPS COM，原名单完全放行）。
  it.each(["KWPS", "KET", "KWPP", "WPS", "ET", "WPP"])(
    "catches WPS-family %s.Application + Quit",
    (application) => {
      const command = `$app = New-Object -ComObject ${application}.Application; $app.Quit()`;
      expect(findOfficeComQuitCommand(command)).toEqual({ application });
    },
  );

  // 2026-12-03 扩展②：GetActiveObject 抓活实例 + Quit——抓来的几乎必然是用户
  // 正开着的实例，原闸只认「创建+Quit」，这条路径整个绕过。
  it("catches GetActiveObject attach + Quit (the user's live instance)", () => {
    const command = [
      "$word = [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')",
      "$word.Quit()",
    ].join("\n");
    expect(findOfficeComQuitCommand(command)).toEqual({ application: "Word" });
  });

  it("catches GetActiveObject + Quit for WPS KET in one line", () => {
    const command =
      "$ket = [Runtime.InteropServices.Marshal]::GetActiveObject('KET.Application'); $ket.Quit()";
    expect(findOfficeComQuitCommand(command)).toEqual({ application: "KET" });
  });

  it("catches quit without parentheses on an attached instance", () => {
    const command =
      "$excel = [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application'); $excel.Quit";
    expect(findOfficeComQuitCommand(command)).toEqual({ application: "Excel" });
  });

  it("still allows GetActiveObject probe + closing only our own document", () => {
    const command = [
      "$ket = [Runtime.InteropServices.Marshal]::GetActiveObject('KET.Application')",
      "$wb = $ket.Workbooks.Open('E:\\out\\mine.xlsx', 0, $true)",
      "$wb.Close($false)",
    ].join("\n");
    expect(findOfficeComQuitCommand(command)).toBeNull();
  });

  it("allows .Quit on non-Office COM even when attached", () => {
    const command =
      "$shell = [Runtime.InteropServices.Marshal]::GetActiveObject('Shell.Application'); $shell.Quit()";
    expect(findOfficeComQuitCommand(command)).toBeNull();
  });

  it("is case insensitive", () => {
    const command = "$p = new-object -comobject powerpoint.application; $p.quit()";
    expect(findOfficeComQuitCommand(command)).toEqual({ application: "powerpoint" });
  });

  it("allows closing only our own document", () => {
    const command = [
      "$ppt = New-Object -ComObject PowerPoint.Application",
      "$pres = $ppt.Presentations.Open('out.pptx', $true, $false, $false)",
      "$pres.Close()",
    ].join("\n");
    expect(findOfficeComQuitCommand(command)).toBeNull();
  });

  it("allows probing an existing instance without quitting it", () => {
    const command =
      "$existing = [Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application'); $existing.Presentations.Open('out.pptx').Close()";
    expect(findOfficeComQuitCommand(command)).toBeNull();
  });

  it("allows the local-tools Outlook calendar skill shape (no Quit)", () => {
    const command = "$Outlook = New-Object -ComObject Outlook.Application; $Outlook.Session.Folders";
    expect(findOfficeComQuitCommand(command)).toBeNull();
  });

  it("allows .Quit without any Office COM creation", () => {
    expect(findOfficeComQuitCommand("node scripts/quit.js --quit")).toBeNull();
    expect(findOfficeComQuitCommand("imap.connection.quit()")).toBeNull();
  });

  it("allows Office names mentioned without COM creation", () => {
    expect(findOfficeComQuitCommand("echo PowerPoint.Application usage; quit()")).toBeNull();
  });
});

describe("resolveOfficeComQuitDenial", () => {
  it("returns a failed tool result carrying the redirect guidance", () => {
    const denial = resolveOfficeComQuitDenial({ command: INCIDENT_COMMAND, cwd: "D:\\work" });
    expect(denial).toBeDefined();
    expect(denial?.details.status).toBe("failed");
    expect(denial?.details.cwd).toBe("D:\\work");
    const text = denial?.content[0]?.type === "text" ? denial.content[0].text : "";
    expect(text).toContain("PowerPoint.Application");
    expect(text).toContain("python-pptx");
    expect(text).toContain("msedge");
    expect(text).toContain("绝不调用 Application.Quit()");
  });

  it("passes non-matching commands through", () => {
    expect(
      resolveOfficeComQuitDenial({ command: "python -X utf8 build.py", cwd: "D:\\work" }),
    ).toBeUndefined();
  });

  it("honors the local diagnostic bypass", () => {
    process.env[BYPASS_ENV] = "1";
    expect(resolveOfficeComQuitDenial({ command: INCIDENT_COMMAND, cwd: "D:\\work" })).toBeUndefined();
    // allowBypass=false keeps the gate closed even with the env set.
    expect(
      resolveOfficeComQuitDenial({ command: INCIDENT_COMMAND, cwd: "D:\\work", allowBypass: false }),
    ).toBeDefined();
  });
});

describe("buildOfficeComQuitDeniedResult", () => {
  it("names the application and the blocked command", () => {
    const result = buildOfficeComQuitDeniedResult({
      command: INCIDENT_COMMAND,
      application: "PowerPoint",
      cwd: "D:\\work",
    });
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toContain("PowerPoint");
    expect(text).toContain("Exec blocked");
    expect(result.details.exitCode).toBeNull();
    expect(result.details.timedOut).toBe(false);
  });
});