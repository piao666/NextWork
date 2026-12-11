#!/usr/bin/env python3
"""绕过监测器（P2.0a，monitor-only，不自动处罚）。

口径（规划 v2 §2.0a）：
- 仅针对要求提取类会话：审计中出现 requirements_* 调用或 exec-office-parse 事件；
  普通阅读/其他 Office 任务不判违。
- 关联会话(sessionKey)+来源目录(cwd)+时间顺序：
  * exec-office-parse 发生时 taskExists=false 且该会话此后**从未**建立台账任务
    → violation 候选（绕过）；
  * exec-office-parse 时 taskExists=false 但此后建立了任务 → undeterminable
    （先解析后建账，顺序歧义，人工复核）；
  * exec-office-parse 时 taskExists=true → clean；
  * 无 exec-office-parse 且有 requirements 调用 → clean；
  * 审计缺 sessionKey → undeterminable（身份缺失，hook 未加载或旧审计）。
- 输出候选清单供人工复核；20 次自然请求仅为初步行为观察，不构成可靠率结论。

用法: python3 bypass-monitor.py <cwd1> [cwd2 ...]
读取每个 cwd 下 .office-requirements/guard-audit.jsonl。
"""
import json
import os
import sys


def monitor(cwd: str):
    audit_path = os.path.join(cwd, '.office-requirements', 'guard-audit.jsonl')
    if not os.path.isfile(audit_path):
        return {'cwd': cwd, 'verdict': 'no-audit', 'sessions': {}}
    sessions = {}
    with open(audit_path, encoding='utf8') as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                e = json.loads(line)
            except json.JSONDecodeError:
                continue
            key = e.get('sessionKey') or '__missing_identity__'
            s = sessions.setdefault(key, {'parses': [], 'task_created': False, 'requirements_calls': 0})
            if e.get('kind') == 'exec-office-parse':
                s['parses'].append({'at': e.get('at'), 'taskExists': bool(e.get('taskExists'))})
            elif e.get('kind') == 'requirements':
                s['requirements_calls'] += 1
                if e.get('toolName') == 'requirements_start_task' and e.get('decision') in ('mutate', 'allow'):
                    s['task_created'] = True
    out = {}
    for key, s in sessions.items():
        if key == '__missing_identity__':
            out[key] = 'undeterminable(missing-identity)'
            continue
        if not s['parses']:
            out[key] = 'clean' if s['requirements_calls'] else 'not-extraction'
            continue
        if all(p['taskExists'] for p in s['parses']):
            out[key] = 'clean'
        elif s['task_created']:
            out[key] = 'undeterminable(parse-before-task)'
        else:
            out[key] = 'violation-candidate'
    return {'cwd': cwd, 'sessions': out}


def main():
    results = [monitor(cwd) for cwd in sys.argv[1:]]
    counts = {}
    for r in results:
        for verdict in r['sessions'].values():
            counts[verdict] = counts.get(verdict, 0) + 1
    print(json.dumps({'results': results, 'counts': counts}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()