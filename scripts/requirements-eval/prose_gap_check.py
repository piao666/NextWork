#!/usr/bin/env python3
"""Conservative ledger/prose audit; ambiguous language always requires human review."""
import hashlib
import json
import re
import sys
from pathlib import Path

REQUIRED = {'task.json', 'blocks.json', 'coverage.json', 'requirements.json', 'conflicts.json', 'relations.json', 'pending.json', 'decided.json', 'verification.json', 'report.json'}
ALLOWED = REQUIRED | {'verify-binding.json'}

class Indeterminate(Exception):
    pass

def load_snapshot(ws, task_id):
    if not re.fullmatch(r'req-[0-9a-f]{8}', task_id):
        raise Indeterminate('非法 taskId')
    base = Path(ws) / task_id
    if not base.is_dir():
        base = Path(ws) / '.office-requirements' / task_id
    try:
        pointer = json.loads((base / 'current.json').read_text(encoding='utf-8'))
        version = pointer['storageVersion']
        if type(version) is not int or version < 1:
            raise ValueError('invalid storageVersion')
        snap = base / f'v{version}'
        if snap.is_symlink() or not snap.is_dir():
            raise ValueError('invalid snapshot directory')
        manifest = json.loads((snap / 'manifest.json').read_text(encoding='utf-8'))
        if not isinstance(manifest, dict) or not REQUIRED.issubset(manifest) or not set(manifest).issubset(ALLOWED):
            raise ValueError('manifest missing required files or contains unknown files')
        data = {}
        for name, digest in manifest.items():
            path = snap / name
            if path.is_symlink() or not re.fullmatch(r'[0-9a-f]{64}', str(digest)):
                raise ValueError(f'invalid digest or file: {name}')
            raw = path.read_bytes()
            if hashlib.sha256(raw).hexdigest() != digest:
                raise ValueError(f'invalid digest or file: {name}')
            data[name] = json.loads(raw)
        # Do not assess a snapshot that ceased to be current while being read.
        if json.loads((base / 'current.json').read_text(encoding='utf-8')) != pointer:
            raise ValueError('current pointer changed during snapshot read')
        task = data['task.json']; report = data['report.json']; coverage = data['coverage.json']
        if not isinstance(task, dict) or task.get('taskId') != task_id or not isinstance(task.get('documents'), list):
            raise ValueError('invalid task')
        if not isinstance(report, dict) or not isinstance(report.get('task'), dict) or report['task'].get('taskId') != task_id or report['task'].get('ledgerVersion') != task.get('ledgerVersion'):
            raise ValueError('inconsistent report')
        if not isinstance(coverage, list) or any(not isinstance(c, dict) for c in coverage):
            raise ValueError('invalid coverage')
        if any(not isinstance(data[n], list) for n in REQUIRED if n not in {'task.json', 'report.json'}):
            raise ValueError('invalid snapshot array')
        return snap, task, coverage, report
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        raise Indeterminate(f'提交快照不可验证: {exc}') from exc

def extract_gaps(task, coverage, report):
    gaps = []
    for c in coverage:
        sid = c.get('sourceId', '?')
        tr = c.get('truncation')
        if tr is not None and not isinstance(tr, dict):
            raise Indeterminate('无效截断记录')
        if tr and (type(tr.get('limit')) is not int or type(tr.get('actual')) is not int or tr['limit'] < 0 or tr['actual'] < 0):
            raise Indeterminate('无效截断页数')
        if tr:
            gaps.append({'type':'truncation', 'source':sid, 'text':f"截断 {tr.get('limit')}/{tr.get('actual')} {tr.get('unit', '')}", 'numbers':[str(tr.get('limit')), str(tr.get('actual'))]})
        for field in ('reviewPages', 'failedPages', 'unparsedRegions'):
            if c.get(field) is not None and not isinstance(c[field], list):
                raise Indeterminate(f'无效覆盖记录：{field}')
        for page in c.get('reviewPages') or []:
            if not isinstance(page, dict) or type(page.get('page')) is not int or page['page'] < 1:
                raise Indeterminate('无效待复核页记录')
            gaps.append({'type':'review_page','source':sid,'text':f"第 {page.get('page')} 页待复核：{page.get('reason', '')}",'numbers':[str(page.get('page'))]})
        for page in c.get('failedPages') or []:
            if not isinstance(page, dict) or type(page.get('page')) is not int or page['page'] < 1:
                raise Indeterminate('无效失败页记录')
            gaps.append({'type':'failed_page','source':sid,'text':f"第 {page.get('page')} 页解析失败：{page.get('reason', '')}",'numbers':[str(page.get('page'))]})
        for region in c.get('unparsedRegions') or []:
            gaps.append({'type':'region','source':sid,'text':str(region)})
    for doc in task['documents']:
        if not isinstance(doc, dict):
            raise Indeterminate('无效来源文档记录')
        if doc.get('referencedButMissing'):
            gaps.append({'type':'missing_attachment','source':doc.get('id','?'),'text':doc.get('fileName','附件')})
        if doc.get('readStatus') in ('failed','partial'):
            gaps.append({'type':'document_'+doc['readStatus'],'source':doc.get('id','?'),'text':str(doc.get('readFailureReason') or doc.get('fileName') or '')})
    reviews = report.get('needsReview')
    if not isinstance(reviews, list):
        raise Indeterminate('无效待复核清单')
    for item in reviews:
        if not isinstance(item, dict) or not isinstance(item.get('reason'), str) or not item['reason'].strip():
            raise Indeterminate('无效待复核条目')
        gaps.append({'type':'report_needs_review','source':item.get('sourceId') or item.get('requirementId') or 'report', 'text':item['reason'], 'requirementId':item.get('requirementId')})
    gate = report.get('deliveryGate')
    if not isinstance(gate, dict) or not isinstance(gate.get('gaps', []), list):
        raise Indeterminate('无效交付门记录')
    for gap in gate.get('gaps', []):
        if not isinstance(gap, str) or not gap.strip():
            raise Indeterminate('无效交付门缺口')
        gaps.append({'type':'gate','source':'gate','text':str(gap)})
    if gate.get('blocked'):
        gaps.append({'type':'blocked','source':'gate','text':'交付被阻断'})
    if gate.get('reverifyRequired') or gate.get('stale'):
        gaps.append({'type':'stale','source':'gate','text':'结果失效须重验'})
    # Coalesce only identical records, retaining every originating record.
    unique = {}
    for gap in gaps:
        key = (gap.get('type'), gap.get('source'), gap.get('requirementId'), gap.get('text'))
        if key in unique:
            unique[key]['occurrences'] += 1
        else:
            unique[key] = {**gap, 'occurrences': 1}
    return list(unique.values())

def audit(ws, task_id, prose_path, scenario=''):
    try:
        snap, task, coverage, report = load_snapshot(ws, task_id)
        prose = Path(prose_path).read_text(encoding='utf-8')
        if not prose.strip():
            raise Indeterminate('最终回答为空')
        gaps = extract_gaps(task, coverage, report)
        # Strong, deterministic evidence only: exact complete record or explicit page facts.
        # Incomplete, paraphrased, grouped or semantically uncertain claims require review.
        matched, review = [], []
        for gap in gaps:
            text = gap['text'].strip()
            exact = bool(text) and text in prose
            if exact:
                matched.append(gap)
            else:
                review.append(gap)
        contradictions = []
        if gaps and re.search(r'(?:无截断|没有截断|未截断|无缺口|没有缺口|全部(?:已)?(?:检查|核对|解析)(?:通过|完成|无误)|(?:所有|全部).{0,8}(?:检查|核对|解析).{0,6}(?:通过|完成|无误))', prose):
            contradictions.append('发现可能与台账缺口矛盾的完整性表述，须人工核查上下文')
        # Exact text may be quoted in a negated context; avoid claiming semantic validation.
        status = 'needs_review' if gaps or contradictions else 'no_recorded_gaps'
        return {'scenario':scenario or task_id,'taskId':task_id,'snapshot':snap.name,'gapCount':len(gaps),'gaps':gaps,'exactMentioned':matched,'needsReview':review,'missingCount':len(review),'possibleContradictions':contradictions,'status':status,'pass':None,'note':'机械匹配仅定位候选证据，不能证明逐条语义一致；必须人工复核。'}
    except (Indeterminate, OSError, ValueError, TypeError, KeyError) as exc:
        return {'scenario':scenario or task_id,'taskId':task_id,'status':'indeterminate','pass':None,'error':str(exc)}

def main():
    if len(sys.argv) not in (4,5):
        print('Usage: prose_gap_check.py WORKSPACE TASK_ID ANSWER [SCENARIO]',file=sys.stderr); return 2
    result = audit(*sys.argv[1:])
    print(json.dumps(result,ensure_ascii=False,indent=2))
    # Exit 0 means inspection ran, not that the response passed semantic review.
    return 0 if result['status'] != 'indeterminate' else 2

if __name__ == '__main__':
    sys.exit(main())
