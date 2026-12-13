import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import prose_gap_check as checker

class AuditTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.task_id = 'req-12345678'
        self.base = self.root / '.office-requirements' / self.task_id
        self.base.mkdir(parents=True)
        self.answer = self.root / 'answer.txt'
        self.answer.write_text('源文件截断，仅处理200页，共205页。', encoding='utf-8')
        self.write_version(1)
        (self.base / 'current.json').write_text('{"storageVersion":1}')

    def tearDown(self):
        self.tmp.cleanup()

    def write_version(self, version, coverage=None):
        snap = self.base / f'v{version}'
        snap.mkdir()
        task = {'taskId':self.task_id,'ledgerVersion':1,'documents':[]}
        data = {name:[] for name in checker.REQUIRED}
        data['task.json'] = task
        data['report.json'] = {'task':task,'needsReview':[],'deliveryGate':{'gaps':[]}}
        data['coverage.json'] = coverage if coverage is not None else [{'sourceId':'src-1','truncation':{'limit':200,'actual':205,'unit':'pages'}}]
        manifest = {}
        for name, content in data.items():
            raw = json.dumps(content,ensure_ascii=False).encode()
            (snap/name).write_bytes(raw)
            manifest[name] = hashlib.sha256(raw).hexdigest()
        (snap/'manifest.json').write_text(json.dumps(manifest))
        return snap

    def audit(self):
        return checker.audit(str(self.root),self.task_id,str(self.answer))

    def rewrite(self, name, content):
        snap = self.base / 'v1'
        raw = json.dumps(content, ensure_ascii=False).encode()
        (snap / name).write_bytes(raw)
        manifest = json.loads((snap / 'manifest.json').read_text())
        manifest[name] = hashlib.sha256(raw).hexdigest()
        (snap / 'manifest.json').write_text(json.dumps(manifest))

    def test_report_needs_review_not_silently_lost(self):
        task = json.loads((self.base / 'v1' / 'task.json').read_text())
        self.rewrite('coverage.json', [])
        self.rewrite('report.json', {'task': task, 'needsReview': [
            {'requirementId': 'R-1', 'reason': '关键条款须人工确认'},
            {'requirementId': 'R-2', 'reason': '关键条款须人工确认'},
        ], 'deliveryGate': {'gaps': []}})
        result = self.audit()
        self.assertEqual(result['status'], 'needs_review')
        self.assertEqual({g['requirementId'] for g in result['gaps']}, {'R-1', 'R-2'})

    def test_pointer_change_during_read_is_indeterminate(self):
        self.write_version(2, [])
        original = Path.read_bytes
        changed = False
        def during_read(path):
            nonlocal changed
            data = original(path)
            if path.name == 'task.json' and not changed:
                changed = True
                (self.base / 'current.json').write_text('{"storageVersion":2}')
            return data
        with patch.object(Path, 'read_bytes', during_read):
            self.assertEqual(self.audit()['status'], 'indeterminate')

    def test_invalid_nested_coverage_and_review_are_indeterminate(self):
        for coverage in [
            [{'sourceId': 's', 'failedPages': ['broken']}],
            [{'sourceId': 's', 'reviewPages': None, 'failedPages': [{'page': '2'}]}],
            [{'sourceId': 's', 'truncation': 'broken'}],
        ]:
            with self.subTest(coverage=coverage):
                self.rewrite('coverage.json', coverage)
                self.assertEqual(self.audit()['status'], 'indeterminate')
        self.rewrite('coverage.json', [])
        task = json.loads((self.base / 'v1' / 'task.json').read_text())
        self.rewrite('report.json', {'task':task, 'needsReview':['bad'], 'deliveryGate':{'gaps':[]}})
        self.assertEqual(self.audit()['status'], 'indeterminate')

    def test_empty_answer_indeterminate(self):
        self.answer.write_text('')
        self.assertEqual(self.audit()['status'],'indeterminate')
        self.assertIsNone(self.audit()['pass'])

    def test_uncommitted_version_ignored(self):
        self.write_version(2, [])
        self.assertEqual(self.audit()['snapshot'],'v1')
        self.assertEqual(self.audit()['gapCount'],1)

    def test_corrupt_pointer_and_missing_and_tampered(self):
        pointer = self.base/'current.json'
        pointer.write_text('{')
        self.assertEqual(self.audit()['status'],'indeterminate')
        pointer.write_text('{"storageVersion":1}')
        (self.base/'v1'/'coverage.json').unlink()
        self.assertEqual(self.audit()['status'],'indeterminate')

    def test_failed_pages_extracted(self):
        import shutil
        shutil.rmtree(self.base/'v1')
        self.write_version(1,[{'sourceId':'src-1','failedPages':[{'page':2,'reason':'损坏'}]}])
        self.assertIn('failed_page',[g['type'] for g in self.audit()['gaps']])

    def test_wrong_page_negation_and_only_one_gap_never_pass(self):
        import shutil
        shutil.rmtree(self.base/'v1')
        self.write_version(1,[{'sourceId':'src-1','truncation':{'limit':200,'actual':205,'unit':'pages'},'failedPages':[{'page':2,'reason':'损坏'}]}])
        for prose in ['全篇无截断，200/205页', '仅处理第1页', '已发现截断', '全部检查通过']:
            with self.subTest(prose=prose):
                self.answer.write_text(prose,encoding='utf-8')
                result=self.audit()
                self.assertEqual(result['status'],'needs_review')
                self.assertIsNone(result['pass'])
                self.assertGreater(result['missingCount'],0)
        self.answer.write_text('全篇无截断',encoding='utf-8')
        self.assertTrue(self.audit()['possibleContradictions'])

if __name__ == '__main__': unittest.main()
