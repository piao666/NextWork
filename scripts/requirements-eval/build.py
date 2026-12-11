import zipfile, shutil, pymupdf

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
def p(text, style=None):
    ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ''
    return f'<w:p w:rsidR="00D1">{ppr}<w:r><w:t>{text}</w:t></w:r></w:p>'
def tbl(rows):
    out = '<w:tbl>'
    for row in rows:
        out += '<w:tr>' + ''.join('<w:tc>' + p(c) + '</w:tc>' for c in row) + '</w:tr>'
    return out + '</w:tbl>'
def build(path, body):
    doc = f'<?xml version="1.0"?><w:document {W}><w:body>' + ''.join(body) + '</w:body></w:document>'
    ct = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('[Content_Types].xml', ct); z.writestr('_rels/.rels', rels); z.writestr('word/document.xml', doc)

C = __import__('os').environ.get('P1_CORPUS_DIR', '/tmp/p1-corpus/')
# 复用既有样本
for f in ['招标样例.docx','招标样例.pdf','混合扫描.pdf','招标原文.docx','补遗一.docx','长文档.docx','数字保真.docx']:
    shutil.copy(f'/tmp/p1-samples/{f}', C+f)

build(C+'合同样本.docx', [
    p('设备采购合同', 'Heading1'),
    p('甲方：某某科技有限公司。乙方：某某设备有限公司。'),
    p('合同总价为人民币120万元，含13%增值税。'),
    p('付款方式：合同签订后7日内支付30%预付款，验收合格后支付65%，质保期满支付5%尾款。'),
    p('交货期：合同生效后60日历天内交货至甲方指定地点。'),
    p('质保期为验收合格之日起24个月。'),
    p('乙方逾期交货的，每日按合同总价的0.5‰支付违约金，累计不超过合同总价的5%。'),
    p('争议解决：协商不成的，向甲方所在地人民法院提起诉讼。'),
])
build(C+'投稿规范.docx', [
    p('《某某学报》投稿规范', 'Heading1'),
    p('论文须包含中英文摘要，中文摘要不超过300字。'),
    p('正文篇幅以8000-12000字为宜。'),
    p('参考文献须采用GB/T 7714-2015顺序编码制。'),
    p('图表须随文排版，图题置于图下方，表题置于表上方。'),
    p('投稿须附第一作者简介与基金项目信息；双盲评审稿件须删除作者信息。'),
])
build(C+'表格密集.docx', [
    p('第三章 技术规格', 'Heading1'),
    tbl([['序号','项目','要求'],
         ['1','服务器CPU','须不低于16核'],
         ['2','内存','须不低于128GB'],
         ['3','存储','须配置RAID10，可用容量须不低于4TB'],
         ['4','质保','须为原厂3年质保']]),
    p('以上参数为实质性要求，不满足将导致投标无效。'),
])
build(C+'多义务段落.docx', [
    p('投标人须具备独立法人资格，须提交营业执照副本复印件，并须在投标文件中提供近三年财务审计报告。'),
    p('联合体投标的，须提交联合体协议并明确牵头人。'),
])
print('corpus built:', len([f for f in __import__('os').listdir(C) if f.endswith(('.docx','.pdf'))]), 'documents')
