@echo off
rem ============================================================================
rem  双击启动 NextWork Test 安装版的 laya 灰度实验环境（外层入口）。
rem  本文件解决「Windows 默认双击 .ps1 是用记事本打开」的问题 —— 真正的
rem  环境注入逻辑在同目录 start-laya-installed.ps1，由本入口调用。
rem ============================================================================

pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-laya-installed.ps1" %*
if errorlevel 1 (
  echo.
  echo [!] 启动失败，请阅读上方红字提示。按任意键关闭...
  pause >nul
)
