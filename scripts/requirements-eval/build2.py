import zipfile, pymupdf

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
def p(text, style=None):
    ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ''
    return f'<w:p w:rsidR="00E1">{ppr}<w:r><w:t>{text}</w:t></w:r></w:p>'
def build(path, body, extra=None):
    doc = f'<?xml version="1.0"?><w:document {W}><w:body>' + ''.join(body) + '</w:body></w:document>'
    ct = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'
    rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    drels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rIdF" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>'
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('[Content_Types].xml', ct); z.writestr('_rels/.rels', rels)
        z.writestr('word/document.xml', doc); z.writestr('word/_rels/document.xml.rels', drels)
        z.writestr('word/header1.xml', f'<w:hdr {W}><w:p><w:r><w:t>页眉：投标文件须逐页小签。</w:t></w:r></w:p></w:hdr>')
        z.writestr('word/footer1.xml', f'<w:ftr {W}><w:p><w:r><w:t>页脚：副本须加盖骑缝章。</w:t></w:r></w:p></w:ftr>')
        for name, content in (extra or {}).items(): z.writestr(name, content)

C = __import__('os').environ.get('P1_CORPUS_DIR', '/tmp/p1-corpus/')
# e1 页眉页脚含要求 + 嵌套表格 + 拆分run + 文本框
nested = '<w:tbl><w:tr><w:tc>' + p('外层：资质要求') + '<w:tbl><w:tr><w:tc>' + p('内层：须附ISO9001证书') + '</w:tc></w:tr></w:tbl>' + '</w:tc></w:tr></w:tbl>'
sdt = '<w:sdt><w:sdtContent>' + p('文本框内：报价须保留两位小数。') + '</w:sdtContent></w:sdt>'
split = '<w:p><w:r><w:t>编号须写</w:t></w:r><w:r><w:t>007</w:t></w:r><w:r><w:t>号。</w:t></w:r></w:p>'
build(C+'结构边界.docx', [p('第四章 签署与装订', 'Heading1'), nested, sdt, split, p('正文须双面打印。')])
# e2 同文档内冲突（同subject不同值）
build(C+'内部冲突.docx', [p('投标保证金须为人民币贰万元整。'), p('投标保证金须为人民币伍万元整。')])
# e3 补遗链（两补遗，含循环尝试素材）
build(C+'补遗二.docx', [p('现将投标保证金修改为人民币捌万元整。')])
# e4 空文档 / 无要求文档
build(C+'空文档.docx', [])
build(C+'无要求叙述.docx', [p('本项目背景介绍：某某单位拟采购设备一批。'), p('历史沿革叙述若干。')])
# e5 损坏 docx（坏zip）
open(C+'损坏文件.docx','wb').write(b'PK\x03\x04 corrupted not a zip')
# e6 不支持格式 .doc
open(C+' legacy.doc'.strip(),'wb').write(b'\xd0\xcf\x11\xe0 legacy binary placeholder')
# e7 全扫描 PDF（3页纯图片）
src = pymupdf.open(); pg = src.new_page(); pg.insert_text((72,72),'全扫描页：须携带原件。',fontname='china-s',fontsize=12)
pix = src[0].get_pixmap()
d = pymupdf.open()
for _ in range(3):
    pg2 = d.new_page(); pg2.insert_image(pg2.rect, pixmap=pix)
d.save(C+'全扫描.pdf')
# e8 超页 PDF（205页，触发 maxPages=200 截断）
d = pymupdf.open()
for i in range(205):
    pg = d.new_page(); pg.insert_text((72,72), f'第{i+1}页 一般说明。', fontname='china-s', fontsize=10)
pg = d[204]; pg.insert_text((72,120),'末页要求：须提交电子版U盘。',fontname='china-s',fontsize=10)
d.save(C+'超页.pdf')
print('extended corpus built')
