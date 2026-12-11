#!/usr/bin/env python3
"""绕过监测器（会话侧事后检测，hook 无关降级路径）。

spike 结论（2026-12-11）：本运行时 before_tool_call typed hook 注册成功但未被 dispatch
（exec 与 MCP 路径均无 handler 调用证据）；MCP bundle callTool 路径源码上亦不经过 hook。
故监测降级为会话侧事后检测：读 sqlite 会话消息，识别 exec 解析 office 源文件命令，
关联会话 cwd 下台账任务的存在与时间顺序。口径同 bypass-monitor.py：
仅提取类会话判违；证据不足报 undeterminable；不自动处罚。

用法: python3 bypass-monitor-sessions.py <sqlite-path> [--since ISO]
"""
import json
import os
import re
import sqlite3
import sys

OFFICE_PARSE_RE = re.compile(
    r'(zipfile|pymupdf|fitz|pdfplumber|pypdf|jszip|python-docx|docx2txt|unzip)[\s\S]{0,200}?\.(docx|pdf)'
    r'|\.(docx|pdf)[\s\S]{0,120}?(zipfile|pymupdf|fitz|pdfplumber|pypdf|jszip)', re.I)
EXTRACT_INTENT_RE = re.compile(r'提取.{0,12}(要求|条款)|逐条|响应矩阵|核对规范|合规审查')


def task_dirs(cwd):
    root = os.path.join(cwd, '.office-requirements')
    out = []
    if not os.path.isdir(root):
        return out
    for name in os.listdir(root):
        cur = os.path.join(root, name, 'current.json')
        if re.match(r'^req-[0-9a-f]{8}$', name) and os.path.isfile(cur):
            out.append(os.path.join(root, name))
    return out


def main():
    db = sys.argv[1]
    con = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
    sessions = con.execute(
        "SELECT id, cwd, created_at FROM cowork_sessions WHERE cwd IS NOT NULL AND cwd != ''").fetchall()
    results = []
    for sid, cwd, created in sessions:
        rows = con.execute(
            'SELECT type, content, sequence FROM cowork_messages WHERE session_id=? ORDER BY sequence', (sid,)).fetchall()
        text_all = '\n'.join(str(c) for _, c, _ in rows)
        if not EXTRACT_INTENT_RE.search(text_all):
            continue  # 非提取类会话不判违
        parses = []
        task_created = False
        for typ, content, seq in rows:
            c = str(content)
            meta = None
            if typ == 'tool_use':
                try:
                    meta = json.loads(con.execute(
                        'SELECT metadata FROM cowork_messages WHERE session_id=? AND sequence=?',
                        (sid, seq)).fetchone()[0] or '{}')
                except (TypeError, json.JSONDecodeError):
                    meta = None
            if meta and meta.get('toolName') == 'exec':
                command = str((meta.get('toolInput') or {}).get('command') or '')
                if OFFICE_PARSE_RE.search(command):
                    parses.append(seq)
            elif typ == 'tool_use' and OFFICE_PARSE_RE.search(c):
                parses.append(seq)
            if (meta and meta.get('toolName') == 'requirements_start_task') or (
                    'requirements_start_task' in c and typ in ('tool_use', 'tool_result')):
                task_created = True
        if not parses:
            verdict = 'clean' if task_created else 'not-extraction-no-parse'
        elif task_created:
            verdict = 'undeterminable(parse-before-task)'
        else:
            verdict = 'violation-candidate'
        results.append({'session': sid, 'cwd': cwd, 'parses': len(parses),
                        'task_created': task_created, 'verdict': verdict})
    counts = {}
    for r in results:
        counts[r['verdict']] = counts.get(r['verdict'], 0) + 1
    print(json.dumps({'results': results, 'counts': counts}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()