#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Office 技能运行时预检（F-09 / F-13，nextclaw 注入，2026-12-02）。

背景（评测实证）：C1 lxml 缺失挂起 kill ~50s、C3 四连探路 ~70s；双 Python 运行时
能力不同（用户级缺 python-pptx/Pillow），模型每次现探。本脚本**一次跑完**环境判定，
输出 JSON 供模型直接读——技能入口先跑它，以其输出为准，不要自行多轮探路。

用法：
    python preflight.py --json          # 完整预检，JSON 输出（推荐）
    python preflight.py                 # 同上（默认即 JSON）
    python preflight.py --timeout 3     # 单项探测超时秒数（默认 3）

探测面：
  ① Python 解释器：当前解释器 + 随包/用户级运行时发现（LOBSTERAI_PYTHON_ROOT、
     PYTHON/PY 环境变量、%APPDATA%/*/runtimes/python-win、仓库 resources/python-win，
     口径与 src/main/libs/pythonRuntime.ts appendPythonRuntimeToEnv 一致：用户级优先）。
  ② 关键模块：lxml/openpyxl/Pillow/python-pptx/defusedxml/xlsxwriter/python-docx，
     每项独立子进程 import 探测，**带超时**（Windows 无 SIGALRM，用 subprocess
     timeout；挂起的 import 到点 kill，不会拖死整个预检）。defusedxml 额外探
     office-base/vendor 随包副本。
  ③ Node 侧：node 版本 + pptxgenjs/jszip（sharp/react 顺带）探测。探测口径 =
     脚本内自包含解析（按技能 node_modules 显式 paths 找包，等同 require(绝对路径)），
     不靠 NODE_PATH（可能被宿主剥离，也可能由 shim 注入）；裸 require 的可用性
     记在 bare 字段里仅供参考，不作 available 判据（还受当前目录 node_modules 影响）。
  ④ 系统工具：soffice/msedge/headless_browser（PATH + 各平台常见安装路径，只查文件与
     执行权限，不启动窗口）、PowerPoint/WPS/Excel COM（只查注册表 ProgID，**不创建
     COM 实例**，快速失败）。
  ⑤ 每项给 available/path/version/error；总耗时目标 <10s（并行探测）。

退出码：0 预检完成（个别项不可用也在 JSON 里报，不算脚本失败）/ 1 参数错误。
"""

from __future__ import annotations

import argparse
import concurrent.futures
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent          # office-base/scripts
OFFICE_BASE = HERE.parent                       # office-base
SKILLS_ROOT = OFFICE_BASE.parent                # SKILLs
REPO_ROOT = SKILLS_ROOT.parent                  # 仓库根（源码布局）

PY_MODULES = ["lxml", "openpyxl", "PIL", "pptx", "defusedxml", "xlsxwriter", "docx"]
NODE_MODULES = ["pptxgenjs", "jszip", "sharp", "react"]
COM_PROGIDS = {
    "powerpoint_com": ["PowerPoint.Application"],
    "wps_presentation_com": ["KWPP.Application", "WPP.Application"],
    "excel_com": ["Excel.Application", "KET.Application"],
    "word_com": ["Word.Application", "KWPS.Application"],
}


def _run(cmd: list[str], timeout: float, env: dict | None = None) -> tuple[int, str, str]:
    """子进程跑一条探测命令，超时 kill。返回 (returncode, stdout, stderr)；超时 rc=-1。"""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           env=env, encoding="utf-8", errors="replace")
        return p.returncode, p.stdout.strip(), p.stderr.strip()
    except subprocess.TimeoutExpired:
        return -1, "", f"timeout>{timeout}s（探测已 kill，不挂起）"
    except OSError as e:
        return -2, "", f"{type(e).__name__}: {e}"


# --- ① Python 运行时发现 ----------------------------------------------------

def discover_pythons() -> list[dict]:
    """候选解释器列表（去重）。口径与 pythonRuntime.ts 一致：用户级优先于随包。"""
    candidates: list[tuple[str, Path]] = []

    def add(source: str, p: Path):
        if p.is_file() and all(p.resolve() != q.resolve() for _, q in candidates):
            candidates.append((source, p))

    add("current", Path(sys.executable))
    for var in ("LOBSTERAI_PYTHON_ROOT",):
        v = os.environ.get(var)
        if v:
            add(f"env:{var}", Path(v) / "python.exe")
    for var in ("PYTHON", "PY"):
        v = os.environ.get(var)
        if v:
            add(f"env:{var}", Path(v))
    appdata = os.environ.get("APPDATA")
    if appdata:
        for hit in sorted(glob.glob(os.path.join(appdata, "*", "runtimes", "python-win", "python.exe"))):
            add("appdata-runtimes", Path(hit))
    add("repo-bundled", REPO_ROOT / "resources" / "python-win" / "python.exe")
    # 安装态：<app>/resources/python-win（SKILLS_ROOT 可能在 app/resources/app/SKILLs 下）
    for up in (SKILLS_ROOT.parent, SKILLS_ROOT.parent.parent):
        add("app-bundled", up / "resources" / "python-win" / "python.exe")
    # nextclaw-mod 2026-12-02 E1/E3 实测：SKILLs 同步到 %APPDATA%/<app>/SKILLs 后，
    # 上面两级 parent 都够不到安装目录（D:/Next-test/NextWork/resources/python-win，
    # 唯一带 openpyxl 的运行时）。用 LOBSTERAI_APP_ROOT / 常见安装盘符兜底发现。
    for var in ("LOBSTERAI_APP_ROOT", "NEXTWORK_APP_ROOT"):
        v = os.environ.get(var)
        if v:
            add(f"env:{var}", Path(v) / "resources" / "python-win" / "python.exe")
    for drive in ("C:", "D:", "E:"):
        for pat in (f"{drive}/Next-test/*/resources/python-win/python.exe",
                    f"{drive}/NextWork*/resources/python-win/python.exe",
                    f"{drive}/Program Files/NextWork*/resources/python-win/python.exe"):
            for hit in sorted(glob.glob(pat)):
                add("install-dir", Path(hit))
    which = shutil.which("python")
    if which:
        add("PATH", Path(which))

    out = []
    for source, p in candidates:
        rc, so, se = _run([str(p), "-c", "import sys;print(sys.version.split()[0])"], 3)
        out.append({"source": source, "path": str(p),
                    "available": rc == 0,
                    "version": so if rc == 0 else None,
                    "error": se or None if rc != 0 else None})
    return out


# --- ② Python 模块探测（子进程 + 超时） -------------------------------------

_PROBE_MOD = (
    "import importlib, json, sys\n"
    "name = sys.argv[1]\n"
    "try:\n"
    "    m = importlib.import_module(name)\n"
    "    print(json.dumps({'ok': True, 'version': getattr(m, '__version__', None)}))\n"
    "except Exception as e:\n"
    "    print(json.dumps({'ok': False, 'error': type(e).__name__ + ': ' + str(e)}))\n"
)


def probe_python_modules(pythons: list[dict], timeout: float) -> dict:
    """对每个可用解释器探测关键模块。每项独立子进程，超时即 kill（lxml 挂起兜底）。"""
    results = {}
    jobs = []
    for rt in pythons:
        if not rt["available"]:
            continue
        for mod in PY_MODULES:
            jobs.append((rt["path"], mod))
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(_run, [py, "-c", _PROBE_MOD, mod], timeout): (py, mod)
                for py, mod in jobs}
        for fut in concurrent.futures.as_completed(futs):
            py, mod = futs[fut]
            rc, so, se = fut.result()
            entry = {"available": False, "version": None, "error": None}
            if rc == -1:
                entry["error"] = se  # timeout
            elif rc == 0:
                try:
                    j = json.loads(so)
                    entry["available"] = bool(j.get("ok"))
                    entry["version"] = j.get("version")
                    entry["error"] = j.get("error")
                except json.JSONDecodeError:
                    entry["error"] = f"探测输出不可解析: {so[:120]}"
            else:
                entry["error"] = se or f"exit={rc}"
            results.setdefault(py, {})[mod] = entry
    # defusedxml 随包副本（vendor）——两份运行时都没装时的正路
    vendor = OFFICE_BASE / "vendor" / "defusedxml"
    results["_vendor_defusedxml"] = {
        "available": vendor.is_dir(),
        "path": str(vendor),
        "note": "sys.path 前置 office-base/vendor 即可 import（见各 SKILL.md 引导写法）",
    }
    return results


# --- ③ Node 侧 --------------------------------------------------------------

_PROBE_NODE = (
    "const fs = require('fs'), path = require('path');\n"
    "const out={};\n"
    # 探测口径 = 模型脚本实际可用的方式：脚本内绝对路径/__dirname 解析
    # （paths 显式给技能 node_modules，不依赖 NODE_PATH —— 它可能被宿主剥离，
    # 也可能由 shim 注入）。同时记录裸 require 是否成功（受 shim 注入、当前目录
    # node_modules 等解析影响，仅作诊断，不用它当 available 判据）。
    "const paths = process.argv[2].split(path.delimiter).filter(Boolean);\n"
    "for (const name of process.argv[1].split(',')) {\n"
    "  let version = null, resolved = null, bare = false;\n"
    "  try { resolved = require.resolve(name, { paths }); } catch {}\n"
    "  if (resolved) {\n"
    "    let dir = path.dirname(resolved);\n"
    "    for (let i = 0; i < 8; i++) {\n"
    "      const pj = path.join(dir, 'package.json');\n"
    "      if (fs.existsSync(pj)) {\n"
    "        try { const j = JSON.parse(fs.readFileSync(pj, 'utf8'));\n"
    "              if (j.name === name) { version = j.version; break; } } catch {}\n"
    "      }\n"
    "      const up = path.dirname(dir); if (up === dir) break; dir = up;\n"
    "    }\n"
    "    try { require(resolved); } catch (e) {\n"
    "      out[name] = {available:false, error:String(e.code||e.message), path:resolved};\n"
    "      continue;\n"
    "    }\n"
    "  }\n"
    "  try { require(name); bare = true; } catch {}\n"
    "  if (resolved) {\n"
    "    out[name] = {available:true, version, type:'loaded-by-path', bare, path:resolved};\n"
    "  } else {\n"
    "    out[name] = {available:false, error:'MODULE_NOT_FOUND', bare};\n"
    "  }\n"
    "}\n"
    "console.log(JSON.stringify(out));\n"
)


def probe_node(timeout: float) -> dict:
    node = shutil.which("node")
    if not node:
        return {"node": {"available": False, "error": "PATH 上无 node"}, "modules": {}}
    rc, so, _ = _run([node, "-v"], timeout)
    info = {"node": {"available": rc == 0, "path": node,
                     "version": so.lstrip("v") if rc == 0 else None}}
    # 探测口径与文档一致：脚本内自包含解析（按技能 node_modules 显式 paths 找包）。
    # 不再用「自造 NODE_PATH 环境变量跑子进程」的方式 —— 那样测的是注入环境的
    # 加载能力；真实 exec 可能剥离 NODE_PATH 或由 shim 注入，不能靠它保证可用。
    # 顺序：pptx 技能 node_modules 优先，其次 xlsx/仓库根。
    node_paths = [str(SKILLS_ROOT / "pptx" / "node_modules"),
                  str(SKILLS_ROOT / "xlsx" / "node_modules"),
                  str(REPO_ROOT / "node_modules")]
    # Node 侧预算放宽到 max(timeout, 5)：sharp 原生绑定冷加载实测 ~1.4s，
    # 叠加并行负载时 3s 会误杀；Python 模块探测仍用严格 timeout（挂起兜底）。
    rc, so, se = _run([node, "-e", _PROBE_NODE, ",".join(NODE_MODULES),
                       os.pathsep.join(node_paths)], max(timeout, 5.0))
    modules = {}
    if rc == 0:
        try:
            modules = json.loads(so)
        except json.JSONDecodeError:
            modules = {"_error": {"available": False, "error": so[:200]}}
    else:
        modules = {"_error": {"available": False, "error": se or f"exit={rc}"}}
    info["modules"] = modules
    info["resolve_paths"] = node_paths
    info["how"] = ("按路径解析（脚本内 require(绝对路径) / require.resolve(paths)）；"
                   "bare=true 表示裸 require 碰巧成功，受 shim 注入或当前目录 node_modules 等解析影响，仅作诊断，不是可用性判据")
    return info


# --- ④ 系统工具 / COM -------------------------------------------------------

def _which_with_fallbacks(name: str, extra: list[str]) -> dict:
    hit = shutil.which(name)
    if hit:
        return {"available": True, "path": hit}
    for p in extra:
        if Path(p).is_file():
            return {"available": True, "path": p}
    return {"available": False, "path": None, "error": "where/常见路径均未找到"}


def _headless_browser_specs(platform: str | None = None, env: dict | None = None) -> list:
    """返回 (name, PATH 命令, 绝对路径) 候选；仅用于 CLI 截图，不包括 GUI 自动化。"""
    platform = platform or sys.platform
    env = os.environ if env is None else env
    if platform == "darwin":
        return [
            ("Google Chrome", [], [
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            ]),
            ("Chromium", [], ["/Applications/Chromium.app/Contents/MacOS/Chromium"]),
            ("Microsoft Edge", [], [
                "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            ]),
            ("Brave Browser", [], [
                "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            ]),
        ]
    if platform.startswith("win"):
        pf = env.get("ProgramFiles", r"C:\Program Files")
        pf86 = env.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
        local = env.get("LOCALAPPDATA", "")
        chrome_paths = [
            rf"{pf}\Google\Chrome\Application\chrome.exe",
            rf"{pf86}\Google\Chrome\Application\chrome.exe",
        ]
        if local:
            chrome_paths.append(rf"{local}\Google\Chrome\Application\chrome.exe")
        return [
            ("Microsoft Edge", ["msedge"], [
                rf"{pf86}\Microsoft\Edge\Application\msedge.exe",
                rf"{pf}\Microsoft\Edge\Application\msedge.exe",
            ]),
            ("Google Chrome", ["chrome"], chrome_paths),
            ("Brave Browser", [], [rf"{pf}\BraveSoftware\Brave-Browser\Application\brave.exe"]),
        ]
    # Linux 及其他 POSIX 桌面：只探测已知 Chromium CLI，不调用桌面 session。
    return [
        ("Google Chrome", ["google-chrome", "google-chrome-stable"], [
            "/opt/google/chrome/chrome",
        ]),
        ("Chromium", ["chromium", "chromium-browser"], [
            "/usr/bin/chromium", "/snap/bin/chromium",
        ]),
        ("Microsoft Edge", ["microsoft-edge", "microsoft-edge-stable"], [
            "/opt/microsoft/msedge/msedge",
        ]),
        ("Brave Browser", ["brave-browser"], [
            "/opt/brave.com/brave/brave",
        ]),
    ]


def _is_executable_file(path: str) -> bool:
    candidate = Path(path)
    if not candidate.is_file():
        return False
    return os.name == "nt" or os.access(str(candidate), os.X_OK)


def _find_headless_browser(platform: str | None = None, env: dict | None = None,
                           which=None, is_executable=None) -> dict:
    """仅探测可执行文件，不启动浏览器；返回路径供 xlsx 第三级 CLI 直接调用。"""
    which = shutil.which if which is None else which
    is_executable = _is_executable_file if is_executable is None else is_executable
    for name, commands, paths in _headless_browser_specs(platform, env):
        for command in commands:
            hit = which(command)
            if hit and is_executable(hit):
                return {"available": True, "name": name, "path": hit, "error": None}
        for path in paths:
            if path and is_executable(path):
                return {"available": True, "name": name, "path": path, "error": None}
    return {"available": False, "name": None, "path": None,
            "error": "未找到受支持的无头 Chromium CLI 浏览器"}


def probe_system(timeout: float) -> dict:
    out = {}
    pf = os.environ.get("ProgramFiles", r"C:\Program Files")
    pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    local = os.environ.get("LOCALAPPDATA", "")
    out["soffice"] = _which_with_fallbacks("soffice", [
        rf"{pf}\LibreOffice\program\soffice.exe",
        rf"{pf86}\LibreOffice\program\soffice.exe",
    ])
    out["msedge"] = _which_with_fallbacks("msedge", [
        rf"{pf86}\Microsoft\Edge\Application\msedge.exe",
        rf"{pf}\Microsoft\Edge\Application\msedge.exe",
    ])
    out["pdftoppm"] = _which_with_fallbacks("pdftoppm", [])
    # 跨平台 CLI 探测只是可用性线索，不弹窗、不创建浏览器/COM 实例。
    out["headless_browser"] = _find_headless_browser()
    # COM：只查注册表 ProgID 注册，不创建实例（创建会附着用户正在用的 Office）
    if os.name == "nt":
        import winreg
        for key, progids in COM_PROGIDS.items():
            entry = {"available": False, "progid": None, "error": "未注册"}
            for progid in progids:
                try:
                    with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, progid + r"\CLSID"):
                        entry = {"available": True, "progid": progid, "error": None}
                        break
                except OSError:
                    continue
            entry["note"] = "仅注册表探测；使用时绝不 Application.Quit()（见各 SKILL.md 硬规则）"
            out[key] = entry
    else:
        for key in COM_PROGIDS:
            out[key] = {"available": False, "error": "非 Windows"}
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="Office 技能运行时预检（一次跑完，JSON 输出）")
    ap.add_argument("--json", action="store_true", help="JSON 输出（默认行为，兼容显式传入）")
    ap.add_argument("--timeout", type=float, default=3.0, help="单项探测超时秒数（默认 3）")
    args = ap.parse_args()
    t0 = time.monotonic()

    pythons = discover_pythons()
    # 三大块并行：Python 模块 / Node / 系统工具
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
        f_mod = ex.submit(probe_python_modules, pythons, args.timeout)
        f_node = ex.submit(probe_node, args.timeout)
        f_sys = ex.submit(probe_system, args.timeout)
        modules, node_info, system = f_mod.result(), f_node.result(), f_sys.result()

    # nextclaw-mod 2026-12-02 E3 教训：模型只探了 appdata 运行时就断言 openpyxl 不可用，
    # 降级 SheetJS 导致跟踪表无筛选。这里直接给出「哪个解释器带哪个关键模块」的推荐，
    # 模块可用性 = 任一解释器可用即可用，调用时选 recommended 里对应解释器。
    recommended = {}
    for mod in PY_MODULES:
        for rt in pythons:
            entry = modules.get(rt["path"], {}).get(mod)
            if entry and entry.get("available"):
                recommended[mod] = {"python": rt["path"], "version": entry.get("version")}
                break
    result = {
        "preflight_version": 1,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "elapsed_s": round(time.monotonic() - t0, 2),
        "skills_root": str(SKILLS_ROOT),
        "python_runtimes": pythons,
        "python_modules": modules,
        "recommended_python_for": recommended,
        "node": node_info,
        "system": system,
        "usage": "环境判定以本输出为准；模块可用性看 recommended_python_for（任一解释器带该模块即可用，"
                 "用对应 python 路径调用）；仅当所有解释器都缺该模块才走替代路径，不要现场 pip/npm install。",
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
