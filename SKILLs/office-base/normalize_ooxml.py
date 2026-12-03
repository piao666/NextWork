#!/usr/bin/env python3
"""通用 OOXML 子元素顺序归一化 + 去目录条目 + sectPr 归位。

html-to-docx 已发现的全部缺陷都属同一根因：XSD sequence 子元素顺序。
用 lxml 做真正的树操作（正则会被嵌套同名块截断，不可靠）。
依赖：lxml（本机已装 6.1.3）。
"""
import json
import sys
import zipfile
from pathlib import Path

from lxml import etree

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

PPR = ["pStyle","keepNext","keepLines","pageBreakBefore","framePr","widowControl","numPr",
       "suppressLineNumbers","pBdr","shd","tabs","suppressAutoHyphens","kinsoku","wordWrap",
       "overflowPunct","topLinePunct","autoSpaceDE","autoSpaceDN","bidi","adjustRightInd",
       "snapToGrid","spacing","ind","contextualSpacing","mirrorIndents","suppressOverlap",
       "jc","textDirection","textAlignment","textboxTightWrap","outlineLvl","divId","cnfStyle",
       "rPr","sectPr","pPrChange"]
TBLPR = ["tblStyle","tblpPr","tblOverlap","bidiVisual","tblStyleRowBandSize",
         "tblStyleColBandSize","tblW","jc","tblCellSpacing","tblInd","tblBorders","shd",
         "tblLayout","tblCellMar","tblLook","tblCaption","tblDescription"]
CELLMAR = ["top","start","left","bottom","end","right"]
TBLBORDERS = ["top","start","left","bottom","end","right","insideH","insideV"]
TRPR = ["cnfStyle","divId","gridBefore","gridAfter","wBefore","wAfter","cantSplit","trHeight",
        "tblHeader","tblCellSpacing","jc","hidden","ins","del","trPrChange"]
TCPR = ["cnfStyle","tcW","gridSpan","hMerge","vMerge","tcBorders","shd","noWrap","tcMar",
        "textDirection","tcFitText","vAlign","hideMark","headers","cellIns","cellDel",
        "cellMerge","tcPrChange"]
SECTPR = ["headerReference","footerReference","footnotePr","endnotePr","type","pgSz","pgMar",
          "paperSrc","pgBorders","lnNumType","pgNumType","cols","formProt","vAlign","noEndnote",
          "titlePg","textDirection","bidi","rtlGutter","docGrid","printerSettings","sectPrChange"]
RPR = ["rStyle","rFonts","b","bCs","i","iCs","caps","smallCaps","strike","dstrike","outline",
       "shadow","emboss","imprint","noProof","snapToGrid","vanish","webHidden","color","spacing",
       "w","kern","position","sz","szCs","highlight","u","effect","bdr","shd","fitText",
       "vertAlign","rtl","cs","em","lang","eastAsianLayout","specVanish","oMath","rPrChange"]

RULES = {"pPr": PPR, "tblPr": TBLPR, "tblCellMar": CELLMAR, "tblBorders": TBLBORDERS,
         "trPr": TRPR, "tcPr": TCPR, "sectPr": SECTPR, "rPr": RPR,
         "tcMar": CELLMAR, "pBdr": TBLBORDERS,
         # CT_TcBorders 顺序与 CT_TblBorders 不同：top,left,bottom,right（无 start/end 前置）
         "tcBorders": ["top", "start", "left", "bottom", "end", "right", "insideH", "insideV",
                       "tl2br", "tr2bl"]}


def local(tag):
    return tag.split("}")[-1] if isinstance(tag, str) and "}" in tag else tag


def normalize(xml_bytes: bytes, stats: dict, is_document: bool):
    # Local modification (2026-11-26, 核验方): 处理不可信文档，禁 DTD 加载与网络访问，
    # 防 XXE / billion-laughs（lxml 默认 load_dtd=False/no_network=True，此处显式写死）。
    parser = etree.XMLParser(remove_blank_text=False, resolve_entities=False,
                             load_dtd=False, no_network=True, huge_tree=False)
    root = etree.fromstring(xml_bytes, parser)

    # 1) 子元素按 XSD 顺序重排（自底向上，避免父子互相影响）
    for el in list(root.iter()):
        if not isinstance(el.tag, str):
            continue
        name = local(el.tag)
        order = RULES.get(name)
        if order is None or len(el) < 2:
            continue
        kids = [c for c in el if isinstance(c.tag, str)]
        if len(kids) != len(el):
            continue  # 有注释/PI，保守跳过
        idx = lambda c: order.index(local(c.tag)) if local(c.tag) in order else 999
        srt = sorted(kids, key=idx)
        if [id(c) for c in srt] == [id(c) for c in kids]:
            continue
        for c in kids:
            el.remove(c)
        for c in srt:
            el.append(c)
        stats[name] = stats.get(name, 0) + 1

    # 2) body 下的 sectPr 必须是最后一个子元素
    if is_document:
        body = root.find(f"{{{W}}}body")
        if body is not None:
            sects = [c for c in body if isinstance(c.tag, str) and local(c.tag) == "sectPr"]
            if sects:
                s = sects[-1]
                if body[-1] is not s:
                    body.remove(s)
                    body.append(s)
                    stats["sectPr_moved"] = stats.get("sectPr_moved", 0) + 1

    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def main():
    # nextclaw-mod 2026-12-02: 控制台按 GBK 打印中文/替换符会 UnicodeEncodeError 假失败
    # （E1 实测：签名脚本 print 崩溃被误判为门禁失败）。统一 UTF-8 输出，errors=replace 兜底。
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    # nextclaw-mod 2026-12-02: 同路径读写会边读边截断（E1 实测成品 docx 被截成
    # BadZipFile: Truncated file header）。输入输出必须分离，同路径直接拒绝。
    if src.resolve() == dst.resolve():
        print(json.dumps({"error": "src and dst must differ (in-place normalize truncates the zip)",
                          "src": str(src)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(2)
    stats = {}
    zin = zipfile.ZipFile(src)
    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            if info.filename.endswith("/"):
                stats["dir_entries_dropped"] = stats.get("dir_entries_dropped", 0) + 1
                continue
            data = zin.read(info.filename)
            name = info.filename
            if name.startswith("word/") and name.endswith(".xml"):
                try:
                    data = normalize(data, stats, name == "word/document.xml")
                except etree.XMLSyntaxError as e:
                    stats.setdefault("parse_errors", []).append(f"{name}: {e}")
            zout.writestr(name, data)
    zin.close()
    print(json.dumps({"stats": stats, "out": str(dst)}, ensure_ascii=False))


if __name__ == "__main__":
    main()