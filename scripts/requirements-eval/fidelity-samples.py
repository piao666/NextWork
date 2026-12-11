import zipfile
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
def p(text): return f'<w:p><w:r><w:t>{text}</w:t></w:r></w:p>'
body_clean = [
    p('第一段原始文本。'),
    p('第二段含域：'),
    '<w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>',
    '<w:p><w:fldSimple w:instr=" DATE "><w:r><w:t>2026-12-11</w:t></w:r></w:fldSimple></w:p>',
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' + p('表cellA') + '</w:tc><w:tc>' + p('表cellB') + '</w:tc></w:tr></w:tbl>',
    '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/><w:footerReference w:type="default" r:id="rIdF"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>',
]
body_rev = [
    '<w:p><w:commentRangeStart w:id="1"/><w:r><w:t>第一段带批注原始文本。</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>',
    '<w:p><w:ins w:id="10" w:author="rev" w:date="2026-12-11T00:00:00Z"><w:r><w:t>插入修订文本。</w:t></w:r></w:ins><w:del w:id="11" w:author="rev" w:date="2026-12-11T00:00:00Z"><w:r><w:delText>删除修订文本。</w:delText></w:r></w:del></w:p>',
    p('第三段普通文本。'),
    '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/><w:footerReference w:type="default" r:id="rIdF"/></w:sectPr>',
]
ct = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
drels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rIdF" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/><Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
header = f'<w:hdr {W}><w:p><w:r><w:t>页眉保留标识。</w:t></w:r></w:p></w:hdr>'
footer = f'<w:ftr {W}><w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>'
comments = f'<w:comments {W}><w:comment w:id="1" w:author="rev" w:date="2026-12-11T00:00:00Z"><w:p><w:r><w:t>批注内容保留。</w:t></w:r></w:p></w:comment></w:comments>'
styles = f'<w:styles {W}><w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:ind w:firstLine="420"/></w:pPr></w:style></w:styles>'
for name, body in [('clean.docx', body_clean), ('comments-revisions.docx', body_rev)]:
    with zipfile.ZipFile(f'/tmp/p2-fidelity/{name}', 'w') as z:
        z.writestr('[Content_Types].xml', ct); z.writestr('_rels/.rels', rels)
        z.writestr('word/document.xml', f'<?xml version="1.0"?><w:document {W} {R}><w:body>' + ''.join(body) + '</w:body></w:document>')
        z.writestr('word/_rels/document.xml.rels', drels)
        z.writestr('word/header1.xml', header); z.writestr('word/footer1.xml', footer)
        z.writestr('word/comments.xml', comments); z.writestr('word/styles.xml', styles)
print('fidelity samples built')
