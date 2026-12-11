#!/usr/bin/env python3
"""P2.1 保真矩阵 —— 路径 B：解包编辑族（unpack → 改 XML → normalize → validate）。

按 路径×操作×文档特性 记录保留/变化；编辑目标附近的批注/修订/域关系单独检查。
输出 "本测试矩阵覆盖的操作通过/不通过"，不泛化为所有 DOCX 原件编辑保真。
用法: python3 fidelity-edit-family.py <sample.docx> <outdir>
"""
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from lxml import etree

PY = os.environ.get('P1_PYTHON', os.path.expanduser('~/.local/python-3.12/bin/python3'))
OFFICE_BASE = os.path.join(os.path.dirname(__file__), '..', '..', 'SKILLs', 'office-base')

OPS = ['replace_text', 'insert_paragraph', 'delete_paragraph']


def unpack(src, dst):
    with zipfile.ZipFile(src) as z:
        z.extractall(dst)


def repack(dst, out):
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for root, _, files in os.walk(dst):
            for f in files:
                full = os.path.join(root, f)
                z.write(full, os.path.relpath(full, dst))


def apply_op(doc_xml, op):
    if op == 'replace_text':
        return doc_xml.replace('第一段原始文本。', '第一段替换后文本。').replace('第一段带批注原始文本。', '第一段带批注替换后文本。')
    if op == 'insert_paragraph':
        return doc_xml.replace('<w:sectPr>', '<w:p><w:r><w:t>新插入段落。</w:t></w:r></w:p><w:sectPr>', 1)
    if op == 'delete_paragraph':
        return re.sub(r'<w:p>(?:(?!</w:p>).)*?第三段普通文本。(?:(?!</w:p>).)*?</w:p>', '', doc_xml, count=1, flags=re.S) \
            if '第三段普通文本。' in doc_xml else re.sub(r'<w:p>(?:(?!</w:p>).)*?第二段含域：(?:(?!</w:p>).)*?</w:p>', '', doc_xml, count=1, flags=re.S)
    return doc_xml


def parts_map(path):
    with zipfile.ZipFile(path) as z:
        return {n: z.read(n) for n in z.namelist()}


def main():
    src, outdir = sys.argv[1], sys.argv[2]
    os.makedirs(outdir, exist_ok=True)
    orig = parts_map(src)
    results = []
    for op in OPS:
        work = os.path.join(outdir, op)
        shutil.rmtree(work, ignore_errors=True)
        unpack(src, work)
        doc_path = os.path.join(work, 'word', 'document.xml')
        with open(doc_path, encoding='utf8') as fh:
            doc = fh.read()
        changed = apply_op(doc, op)
        with open(doc_path, 'w', encoding='utf8') as fh:
            fh.write(changed)
        raw = os.path.join(outdir, f'{op}.raw.docx')
        repack(work, raw)
        out_docx = os.path.join(outdir, f'{op}.docx')
        norm = subprocess.run([PY, os.path.join(OFFICE_BASE, 'normalize_ooxml.py'), raw, out_docx], capture_output=True, text=True)
        val = subprocess.run([PY, os.path.join(OFFICE_BASE, 'validate.py'), out_docx], capture_output=True, text=True)
        new = parts_map(out_docx)
        preserved, changed_parts = [], []
        for name, content in orig.items():
            if name == 'word/document.xml':
                continue
            other = new.get(name)
            if other is None:
                changed_parts.append(name)
                continue
            try:
                same = etree.tostring(etree.fromstring(content), method='c14n') == etree.tostring(etree.fromstring(other), method='c14n')
            except etree.XMLSyntaxError:
                same = other == content
            (preserved if same else changed_parts).append(name)
        # 编辑目标附近关系检查：批注/修订/域是否仍在 document.xml
        near = {
            'comments_refs': len(re.findall(r'commentReference', new['word/document.xml'].decode('utf8'))),
            'ins': len(re.findall(r'<w:ins ', new['word/document.xml'].decode('utf8'))),
            'del': len(re.findall(r'<w:del ', new['word/document.xml'].decode('utf8'))),
            'fldSimple': len(re.findall(r'fldSimple', new['word/document.xml'].decode('utf8'))),
        }
        orig_near = {
            'comments_refs': len(re.findall(r'commentReference', orig['word/document.xml'].decode('utf8'))),
            'ins': len(re.findall(r'<w:ins ', orig['word/document.xml'].decode('utf8'))),
            'del': len(re.findall(r'<w:del ', orig['word/document.xml'].decode('utf8'))),
            'fldSimple': len(re.findall(r'fldSimple', orig['word/document.xml'].decode('utf8'))),
        }
        # delete_paragraph 允许目标段内的域/批注随段删除；其余操作须全保留
        near_ok = (near == orig_near) if op != 'delete_paragraph' else all(near[k] <= orig_near[k] for k in near)
        results.append({
            'path': 'edit-family',
            'op': op,
            'normalize_exit': norm.returncode,
            'validate_exit': val.returncode,
            'preserved_parts': preserved,
            'changed_parts': changed_parts,
            'near_edit_relations': near,
            'near_relations_ok': near_ok,
            'pass': norm.returncode == 0 and val.returncode == 0 and not changed_parts and near_ok,
        })
    print(json.dumps({'sample': os.path.basename(src), 'results': results}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()