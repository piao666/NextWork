#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""qa_deck.py G6 豁免 / G10 退化框 / G11 数值一致性 的自测（幂等，可重复跑）。

fixture 全部现造在 <repo>/.dev-tmp/qa_deck_fixtures/（untracked，不提交），
每次运行覆盖重建，退出码 0=全过 / 1=有断言失败。

用例
    T1  cx=0 文本框            → G10 error（含 group 内子形状）
    T2  合法豁免               → 水平连接线 cy=0 / 空 group / 0尺寸无字装饰 不报 G10
    T3  图表 14.3 + 备注 14.2% → G11 error（A4 真实事故的最小复现）
    T4  图表 14.3 + 正文 14.2% → G11 error（正文通道）
    T5  完全相等 / 正确舍入 / 差>0.5 / 全精度中间值 / 无百分比语义 → 不报 G11
    T6  0-1 值域归一           → 缓存 0.143（formatCode 0.0%）+ 备注 14.2% → G11 error
    T7  kicker 8pt             → 不报 G6；同页 body 8pt 仍报 G6
    T8  真实 A4 件回归         → 修改前后 G1-G9/C1 issue 列表一致（G6 豁免除外），
                                并输出 G10/G11 结果与覆盖 note
    T9  真实件备注注入 14.2%   → 只读副本改备注后 G11 必须抓出（真实回归案例复现）

运行
    python SKILLs/pptx/scripts/qa_deck_selftest.py
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_REPO = _HERE.parent.parent.parent
_FIXTURES = _REPO / ".dev-tmp" / "qa_deck_fixtures"
_QA = _HERE / "qa_deck.py"
# 2026-12-07：删掉硬编码的 A4 真实件绝对路径（E:\N-log\out\... 只在开发者本人机器上存在，
# 装包里必然找不到）。真实件改为 QA_REAL_DECK 环境变量或 fixtures/real_a4.pptx 提供，
# 都没有时 T8 走 SKIP 而不是 FAIL。

sys.path.insert(0, str(_HERE))
import qa_deck  # noqa: E402

# ---------------------------------------------------------------------------
# 最小 pptx 手写 XML 构造（不依赖 python-pptx，与被测脚本同口径）
# ---------------------------------------------------------------------------
_NS_DECL = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
            'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')
_CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
_RT = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def _sp(sid, name, x, y, cx, cy, text="", sz=1400, ph=None, prst="rect"):
    ph_xml = f'<p:ph type="{ph}"/>' if ph else ""
    runs = (f'<a:r><a:rPr lang="zh-CN" sz="{sz}" dirty="0"/>'
            f'<a:t>{text}</a:t></a:r>') if text else ""
    return (f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{name}"/>'
            f'<p:cNvSpPr txBox="1"/><p:nvPr>{ph_xml}</p:nvPr></p:nvSpPr>'
            f'<p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
            f'<a:prstGeom prst="{prst}"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>'
            f'<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/>'
            f'<a:lstStyle/><a:p>{runs}<a:endParaRPr lang="zh-CN" sz="{sz}"/></a:p></p:txBody></p:sp>')


def _cxn(sid, name, x, y, cx, cy):
    return (f'<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="{sid}" name="{name}"/>'
            f'<p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>'
            f'<p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
            f'<a:prstGeom prst="line"><a:avLst/></a:prstGeom></p:spPr></p:cxnSp>')


def _group(sid, name, cx, cy, children=""):
    return (f'<p:grpSp><p:nvGrpSpPr><p:cNvPr id="{sid}" name="{name}"/>'
            f'<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            f'<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/>'
            f'<a:chOff x="0" y="0"/><a:chExt cx="{cx}" cy="{cy}"/></a:xfrm></p:grpSpPr>'
            f'{children}</p:grpSp>')


def _chart_frame(sid, name, rid, x, y, cx, cy):
    return (f'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{sid}" name="{name}"/>'
            f'<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
            f'<p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></p:xfrm>'
            f'<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
            f'<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="{rid}"/>'
            f'</a:graphicData></a:graphic></p:graphicFrame>')


def _slide_xml(shapes_xml):
    return (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<p:sld {_NS_DECL}><p:cSld><p:spTree>'
            f'<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            f'<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
            f'<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
            f'{shapes_xml}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>')


def _notes_xml(text):
    return (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<p:notes {_NS_DECL}><p:cSld><p:spTree>'
            f'<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            f'<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
            f'<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
            f'<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 1"/>'
            f'<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
            f'<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>'
            f'<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" dirty="0"/>'
            f'<a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp>'
            f'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>')


def _chart_xml(values, ser_name="问卷触达占比（%）", cache_fmt="General", dl_fmt="0.0"):
    pts = "".join(f'<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>' for i, v in enumerate(values))
    return (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" '
            f'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            f'<c:chart><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/>'
            f'<c:ser><c:idx val="0"/><c:order val="0"/>'
            f'<c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/>'
            f'<c:pt idx="0"><c:v>{ser_name}</c:v></c:pt></c:strCache></c:strRef></c:tx>'
            f'<c:dLbls><c:numFmt formatCode="{dl_fmt}" sourceLinked="0"/>'
            f'<c:showVal val="1"/></c:dLbls>'
            f'<c:cat><c:strRef><c:f>Sheet1!$A$2:$A${len(values)+1}</c:f>'
            f'<c:strCache><c:ptCount val="{len(values)}"/>'
            + "".join(f'<c:pt idx="{i}"><c:v>类{i}</c:v></c:pt>' for i in range(len(values)))
            + f'</c:strCache></c:strRef></c:cat>'
            f'<c:val><c:numRef><c:f>Sheet1!$B$2:$B${len(values)+1}</c:f>'
            f'<c:numCache><c:formatCode>{cache_fmt}</c:formatCode>'
            f'<c:ptCount val="{len(values)}"/>{pts}</c:numCache></c:numRef></c:val>'
            f'</c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>'
            f'<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling>'
            f'<c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>'
            f'<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling>'
            f'<c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx>'
            f'</c:plotArea></c:chart></c:chartSpace>')


def build_deck(path: Path, slides: list):
    """slides: [{shapes, notes, chart:{values,ser_name,cache_fmt,dl_fmt}}]"""
    n = len(slides)
    parts = {}
    rels_root = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 f'<Relationships xmlns="{_REL_NS}">'
                 f'<Relationship Id="rId1" Type="{_RT}/officeDocument" Target="ppt/presentation.xml"/>'
                 f'</Relationships>')
    parts["_rels/.rels"] = rels_root
    sld_ids = "".join(f'<p:sldId id="{256+i}" r:id="rId{i+1}"/>' for i in range(n))
    parts["ppt/presentation.xml"] = (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<p:presentation {_NS_DECL}><p:sldIdLst>{sld_ids}</p:sldIdLst>'
        f'<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>'
        f'</p:presentation>')
    pres_rels = "".join(f'<Relationship Id="rId{i+1}" Type="{_RT}/slide" Target="slides/slide{i+1}.xml"/>'
                        for i in range(n))
    parts["ppt/_rels/presentation.xml.rels"] = (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<Relationships xmlns="{_REL_NS}">{pres_rels}</Relationships>')
    overrides = "".join(
        f'<Override PartName="/ppt/slides/slide{i+1}.xml" '
        f'ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
        for i in range(n))
    extra_ct = ""
    for i, s in enumerate(slides):
        k = i + 1
        parts[f"ppt/slides/slide{k}.xml"] = _slide_xml(s["shapes"])
        rels = ""
        rid = 1
        if s.get("chart"):
            c = s["chart"]
            parts[f"ppt/charts/chart{k}.xml"] = _chart_xml(
                c["values"], c.get("ser_name", "问卷触达占比（%）"),
                c.get("cache_fmt", "General"), c.get("dl_fmt", "0.0"))
            rels += f'<Relationship Id="rId{rid}" Type="{_RT}/chart" Target="../charts/chart{k}.xml"/>'
            extra_ct += (f'<Override PartName="/ppt/charts/chart{k}.xml" '
                         f'ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>')
            rid += 1
        if s.get("notes") is not None:
            parts[f"ppt/notesSlides/notesSlide{k}.xml"] = _notes_xml(s["notes"])
            rels += f'<Relationship Id="rId{rid}" Type="{_RT}/notesSlide" Target="../notesSlides/notesSlide{k}.xml"/>'
            extra_ct += (f'<Override PartName="/ppt/notesSlides/notesSlide{k}.xml" '
                         f'ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>')
            rid += 1
        if rels:
            parts[f"ppt/slides/_rels/slide{k}.xml.rels"] = (
                f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                f'<Relationships xmlns="{_REL_NS}">{rels}</Relationships>')
    parts["[Content_Types].xml"] = (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<Types xmlns="{_CT_NS}">'
        f'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        f'<Default Extension="xml" ContentType="application/xml"/>'
        f'<Override PartName="/ppt/presentation.xml" '
        f'ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
        f'{overrides}{extra_ct}</Types>')
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in parts.items():
            z.writestr(name, data)


def run_qa(path: Path, extra: list = None) -> dict:
    """以子进程跑 qa_deck（--skip-structure：fixture 无 theme/layout，S1 不适用）。"""
    out_json = path.with_suffix(".qa.json")
    cmd = [sys.executable, str(_QA), str(path), "--skip-structure", "--json", str(out_json)]
    if extra:
        cmd.extend(extra)
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if not out_json.is_file():
        raise RuntimeError(f"qa_deck 未产出 JSON（exit={proc.returncode}）：{proc.stdout}\n{proc.stderr}")
    return json.loads(out_json.read_text(encoding="utf-8"))


def codes(result: dict, code: str) -> list:
    return [i for i in result["issues"] if i["code"] == code]


# ---------------------------------------------------------------------------
# 用例
# ---------------------------------------------------------------------------
_FAILURES = []


def check(name: str, cond: bool, evidence: str = ""):
    status = "PASS" if cond else "FAIL"
    print(f"[{status}] {name}" + (f"  :: {evidence}" if evidence else ""))
    if not cond:
        _FAILURES.append(name)


def t1_g10_degenerate():
    p = _FIXTURES / "t1_g10_zero_cx.pptx"
    build_deck(p, [
        {"shapes": _sp(2, "ghost-text", 1000000, 1000000, 0, 500000, "幽灵文本框内容")},
        {"shapes": _group(2, "grp", 5000000, 3000000,
                          _sp(3, "inner-zero", 0, 0, 3000000, 0, "组内零高文本"))},
        {"shapes": _sp(2, "ph-zero", 1000000, 1000000, 4000000, 0, "", ph="body")},
    ])
    r = run_qa(p)
    g10 = codes(r, "G10")
    check("T1a cx=0 文本框 → G10 error",
          any(i["slide"] == 1 and i["level"] == "error" and "ghost-text" in (i["shape"] or "") for i in g10),
          f"G10×{len(g10)}")
    check("T1b group 内 cy=0 子形状 → G10 error",
          any(i["slide"] == 2 and "inner-zero" in (i["shape"] or "") for i in g10))
    check("T1c 零高占位符（无文本）→ G10 error",
          any(i["slide"] == 3 and "ph-zero" in (i["shape"] or "") for i in g10))
    check("T1d G10 title 口径", all(i["title"] == "退化框（宽或高为0）" for i in g10))


def t2_g10_exemptions():
    p = _FIXTURES / "t2_g10_exempt.pptx"
    build_deck(p, [{"shapes": (
        _cxn(2, "h-line", 500000, 3000000, 8000000, 0)          # 水平连接线 cy=0 合法
        + _sp(3, "v-line-sp", 500000, 500000, 0, 4000000, "", prst="line")  # sp 画的垂直线
        + _group(4, "empty-grp", 0, 0)                          # 空 group 豁免
        + _sp(5, "zero-decor", 100000, 100000, 0, 0, "")        # 0尺寸无字装饰豁免
        + _sp(6, "normal-body", 1000000, 1000000, 8000000, 2000000, "正常正文内容"))}])
    r = run_qa(p)
    g10 = codes(r, "G10")
    check("T2 连接线/空group/无字0尺寸装饰 → 无 G10", not g10,
          f"G10×{len(g10)}" + (f"：{[i['shape'] for i in g10]}" if g10 else ""))


def t3_g11_notes():
    p = _FIXTURES / "t3_g11_notes_142.pptx"
    build_deck(p, [{"shapes": _chart_frame(2, "chart-main", "rId1", 548640, 1664208, 7223760, 4389120),
                    "chart": {"values": [38.5, 26.5, 14.3, 14.0, 2.3, 4.5]},
                    "notes": "内容种草社区：问卷171/1200=14.2%；电商平台：问卷462/1200=38.5%"}])
    r = run_qa(p)
    g11 = codes(r, "G11")
    hit = [i for i in g11 if i["metrics"].get("literal_pct") == 14.2 and i["metrics"].get("chart_pct") == 14.3]
    check("T3a 备注 14.2% vs 图表 14.3 → G11 error",
          bool(hit) and all(i["level"] == "error" for i in hit),
          hit[0]["detail"][:90] if hit else f"G11×{len(g11)}")
    check("T3b 相等的 38.5% 不报",
          not any(i["metrics"].get("literal_pct") == 38.5 for i in g11))
    check("T3c summary 有覆盖 note",
          any("G11 覆盖" in n for n in r["summary"].get("notes", [])),
          r["summary"].get("notes", [""])[0][:80])


def t4_g11_body():
    p = _FIXTURES / "t4_g11_body_142.pptx"
    build_deck(p, [{"shapes": (
        _chart_frame(2, "chart-main", "rId1", 548640, 1664208, 7223760, 4389120)
        + _sp(3, "takeaway-body", 8284464, 2322576, 3121122, 3511296, "内容种草社区触达14.2%，结构占比偏低")),
        "chart": {"values": [14.3, 38.5]}, "notes": ""}])
    r = run_qa(p)
    g11 = codes(r, "G11")
    check("T4 正文 14.2% vs 图表 14.3 → G11 error",
          any(i["metrics"].get("source") == "正文" and i["metrics"].get("literal_pct") == 14.2 for i in g11),
          f"G11×{len(g11)}")


def t5_g11_no_false_positive():
    p = _FIXTURES / "t5_g11_clean.pptx"
    build_deck(p, [
        # 完全相等 + 正确舍入（67.3160…→67.3）+ 全精度中间值 + 差>0.5 的不同指标
        {"shapes": _chart_frame(2, "chart-main", "rId1", 548640, 1664208, 7223760, 4389120),
         "chart": {"values": [67.3, 14.3]},
         "notes": "高意向率311/462*100=67.3160173160%→67.3%；触达14.3%；另一指标口径为20.0%（差>0.5）"},
        # 无百分比语义（销量），备注 12.2% 与缓存 12153 无关 → 不报
        {"shapes": _chart_frame(2, "chart-main", "rId1", 548640, 1664208, 7223760, 4389120),
         "chart": {"values": [12153, 10252], "ser_name": "月销量（件）", "dl_fmt": "#,##0"},
         "notes": "线上渠道占比12.2%，线下14.0%"},
        # 无图表页：备注随便写 → 不报
        {"shapes": _sp(2, "body", 1000000, 1000000, 8000000, 2000000, "本页无图表"),
         "notes": "历史口径14.2%"},
    ])
    r = run_qa(p)
    g11 = codes(r, "G11")
    check("T5 相等/正确舍入/全精度/差>0.5/无语义/无图表 → 无 G11", not g11,
          f"G11×{len(g11)}" + (f"：{[i['detail'][:60] for i in g11]}" if g11 else ""))


def t6_g11_fraction_norm():
    p = _FIXTURES / "t6_g11_fraction.pptx"
    build_deck(p, [{"shapes": _chart_frame(2, "chart-main", "rId1", 548640, 1664208, 7223760, 4389120),
                    "chart": {"values": [0.143, 0.385], "cache_fmt": "0.0%", "dl_fmt": "0.0%"},
                    "notes": "内容种草社区：14.2%"}])
    r = run_qa(p)
    g11 = codes(r, "G11")
    check("T6 0-1 值域归一（0.143→14.3）→ G11 error",
          any(i["metrics"].get("chart_pct") == 14.3 and i["metrics"].get("literal_pct") == 14.2 for i in g11),
          f"G11×{len(g11)}")


def t7_g6_decor():
    p = _FIXTURES / "t7_g6_kicker.pptx"
    build_deck(p, [{"shapes": (
        _sp(2, "kicker", 548640, 292608, 11094690, 256032, "07 渠道结构", sz=800)
        + _sp(3, "footer-text", 548640, 6309360, 9997410, 274320, "来源：survey_raw.csv", sz=800)
        + _sp(4, "page-num", 11400000, 6309360, 400000, 274320, "8", sz=800)
        + _sp(5, "source-note", 548640, 6000000, 9997410, 274320, "全量、未加权", sz=800)
        + _sp(6, "meta-info", 548640, 5700000, 9997410, 274320, "2026-12", sz=800)
        + _sp(7, "takeaway-body", 8284464, 2322576, 3121122, 3511296, "正文小字仍应被检查", sz=800))}])
    r = run_qa(p)
    g6 = codes(r, "G6")
    decor_hit = [i for i in g6 if any(k in (i["shape"] or "") for k in
                                      ("kicker", "footer-text", "page-num", "source-note", "meta-info"))]
    body_hit = [i for i in g6 if "takeaway-body" in (i["shape"] or "")]
    check("T7a kicker/footer/page-num/source/meta 8pt → 不报 G6", not decor_hit,
          f"G6×{len(g6)}")
    check("T7b 正文 8pt 仍报 G6（豁免不扩大化）", bool(body_hit))


def _issue_key(i):
    return (i["code"], i["level"], i["slide"], i["shape"], i["other"], i["detail"])


def t8_real_regression():
    """真实件回归：只在「有真实样本 + 有 git 历史」的开发环境跑。

    2026-12-07 修正：此前这段硬编码 `E:\\N-log\\out\\test_file\\...` 绝对路径，并用
    `git show HEAD:` 取基线，**在打包产物里必然失败**（装包既没有那个文件，也没有 .git）。
    自测的价值是「验证脚本自身逻辑」，不该依赖开发机的临时产物路径。故改为：
      * 真实件路径可由 QA_REAL_DECK 环境变量指定；未指定时用同目录 fixtures 里的副本；
      * 两者都没有 → SKIP（不算失败），并打印跳过原因；
      * 基线优先用 fixtures 里的快照 qa_deck_baseline.py；没有快照且不是 git 仓库 → SKIP。
    这样开发机仍能跑全量回归，装包里只跑能自足的用例。
    """
    real = os.environ.get("QA_REAL_DECK")
    deck = Path(real) if real else (_FIXTURES / "real_a4.pptx")
    if not deck.is_file():
        check("T8 真实件回归（样本不存在，跳过）", True,
              f"SKIP：未提供真实件（{deck}）。开发机可设 QA_REAL_DECK 指到 A4 样本后跑完整回归")
        return
    # 只读副本
    copy = _FIXTURES / "real_a4_copy.pptx"
    copy.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(deck, copy)
    after = run_qa(copy)

    # 基线来源：① fixtures 里的快照（装包/离线可用）② git HEAD（开发机）
    before_py = _FIXTURES / "qa_deck_baseline.py"
    if not before_py.is_file():
        snap = _FIXTURES / "qa_deck_baseline.py"
        proc = subprocess.run(["git", "show", "HEAD:SKILLs/pptx/scripts/qa_deck.py"],
                              cwd=str(_REPO), capture_output=True, timeout=60)
        if proc.returncode != 0:
            check("T8 真实件回归（无基线快照，跳过）", True,
                  "SKIP：既无 fixtures/qa_deck_baseline.py，也不在 git 仓库内")
            return
        snap.write_bytes(proc.stdout)
    env = dict(os.environ)
    env["PYTHONPATH"] = str(_HERE.parent.parent / "office-base")
    before_json = _FIXTURES / "before_real.json"
    proc = subprocess.run(
        [sys.executable, str(before_py), str(copy), "--skip-structure", "--json", str(before_json)],
        capture_output=True, text=True, timeout=120, env=env)
    if not before_json.is_file():
        check("T8 修改前基线可运行", False, (proc.stdout + proc.stderr)[:300])
        return
    before = json.loads(before_json.read_text(encoding="utf-8"))
    bk = [_issue_key(i) for i in before["issues"]]
    ak = [_issue_key(i) for i in after["issues"] if i["code"] not in ("G10", "G11")]
    # 预期差异（after 允许比 before 少，但不允许**新增**）：
    #   G6  —— 装饰命名元素（kicker/footer/页码/source/meta）豁免（D6b r4 残留项）
    #   G9  —— 图表标签「列表比 vs 集合比」假阳性（A4 r2：chart8 有 3 个 dLbls、
    #          chart1 有 2 个，样式全同却因条数不同被判不一致）
    _EXPECTED_REMOVED = {"G6", "G9"}
    removed = [k for k in bk if k not in ak]
    added = [k for k in ak if k not in bk]
    ok = (not added) and all(
        k[0] in _EXPECTED_REMOVED
        and (k[0] != "G6" or qa_deck._DECOR_NAME_RE.search(k[3] or ""))
        for k in removed)
    check("T8a 真实件 G1-G9/C1 无回归（G6/G9 假阳性豁免除外）", ok,
          f"before={len(bk)} after(除G10/G11)={len(ak)} 豁免移除={len(removed)} 新增={len(added)}")
    g10, g11 = codes(after, "G10"), codes(after, "G11")
    print(f"       真实件 G10×{len(g10)} G11×{len(g11)}；"
          f"{after['summary'].get('notes', [''])[0]}")
    check("T8b 真实件（备注已修成14.3）G11 无误报", not g11,
          f"G11×{len(g11)}")
    # T9：把真实件备注改回事故态 14.2%（只读副本上改），G11 必须抓出
    mutated = _FIXTURES / "real_a4_notes142.pptx"
    with zipfile.ZipFile(copy) as zin, zipfile.ZipFile(mutated, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "ppt/notesSlides/notesSlide8.xml":
                data = data.replace("问卷171/1200=14.3%".encode("utf-8"),
                                    "问卷171/1200=14.2%".encode("utf-8"))
            zout.writestr(item, data)
    r = run_qa(mutated)
    g11 = codes(r, "G11")
    hit = [i for i in g11 if i["slide"] == 8 and i["metrics"].get("literal_pct") == 14.2
           and i["metrics"].get("chart_pct") == 14.3 and i["metrics"].get("source") == "备注"]
    check("T9 真实件备注注入 14.2% → G11 抓出 P8", bool(hit),
          hit[0]["detail"][:110] if hit else f"G11×{len(g11)}")
    if hit:
        (_FIXTURES / "t9_g11_hit.json").write_text(
            json.dumps(hit, ensure_ascii=False, indent=2), encoding="utf-8")


def t10_g12_truth_recompute():
    """G12：错值先入真值源（图表/备注/正文三方自洽）时，只有独立复算能抓。"""
    truth = _FIXTURES / "t10_truth.json"
    truth.write_text(json.dumps({"metrics": {
        # 正确复算 = 14.3（Decimal HALF_UP）；产物里写的是 float 错舍入的 14.2
        "channel_share__neirong": {"unit": "%", "numerator": 171, "denominator": 1200},
        # 真值表自己写错 value → 单独报「自相矛盾」
        "broken_key": {"unit": "%", "numerator": 171, "denominator": 1200, "value": 14.2},
        # 产物里压根没出现 → 按「未使用」处理，不报 issue
        "unused_key": {"unit": "%", "numerator": 462, "denominator": 1200},
    }}, ensure_ascii=False), encoding="utf-8")

    # 三方自洽的错值：图表 14.2 / 备注 14.2% / 正文 14.2% —— G11 不可能报
    p = _FIXTURES / "t10_g12_selfconsistent_wrong.pptx"
    build_deck(p, [{"shapes": (
        _chart_frame(2, "chart-main", "rId1", 548640, 1664208, 7223760, 4389120)
        + _sp(3, "takeaway", 8284464, 2322576, 3121122, 3511296, "内容种草社区 14.2%")),
        "chart": {"values": [14.2]},
        "notes": "内容种草社区：问卷171/1200=14.2%"}])

    r = run_qa(p, ["--truth", str(truth)])
    g11 = codes(r, "G11")
    g12 = codes(r, "G12")
    truth_hit = [i for i in g12 if i["metrics"].get("key") == "channel_share__neirong"]
    check("T10a 三方自洽的错值 14.2 → G11 不报（验证缺口真实存在）", not g11,
          f"G11×{len(g11)}")
    check("T10b 同一产物 → G12 按真值复算抓出 14.3 应然值",
          bool(truth_hit) and truth_hit[0]["metrics"].get("found") == "14.2%"
          and truth_hit[0]["metrics"].get("expected") == "14.3%",
          truth_hit[0]["detail"][:110] if truth_hit else f"G12×{len(g12)}")
    check("T10c 真值表 value 与复算不符 → G12 报「真值表自相矛盾」",
          any(i["metrics"].get("key") == "broken_key" for i in g12),
          [i["title"] for i in g12])
    check("T10d 未出现的指标不刷 warning（只在 note 计数）",
          not any(i["metrics"].get("key") == "unused_key" for i in g12),
          f"G12×{len(g12)}")

    # 正确产物 + 同一真值表 → 不应有 G12 error
    p2 = _FIXTURES / "t10_g12_correct.pptx"
    build_deck(p2, [{"shapes": (
        _chart_frame(2, "chart-main", "rId1", 548640, 1664208, 7223760, 4389120)
        + _sp(3, "takeaway", 8284464, 2322576, 3121122, 3511296, "内容种草社区 14.3%")),
        "chart": {"values": [14.3]},
        "notes": "内容种草社区：问卷171/1200=14.3%"}])
    r2 = run_qa(p2, ["--truth", str(truth)])
    g12b = [i for i in codes(r2, "G12") if i["level"] == "error"
            and i["metrics"].get("key") == "channel_share__neirong"]
    check("T10e 产物值正确（14.3）→ 该指标无 G12 error", not g12b,
          [i["title"] for i in g12b])


def t11_palette_scheme():
    """T11 配色统计解析 schemeClr：纯主题色 deck 不再误报「不同色 1 种/单色 100%」。

    规范要求颜色一律 pres.SchemeColor（pptxgenjs），此前 _palette_stats 只认
    字面量 srgbClr，纯主题色 deck 会把全部填充/文字色都漏掉。
    """
    p = _FIXTURES / "t11_palette_scheme.pptx"
    # 一页三个形状，填充分别用 accent1/accent2/文字用 accent3 —— 全是 schemeClr（无任何 srgbClr）。
    # 主题 theme1.xml 的 clrScheme 给定映射（与 pptxgenjs apply_theme 产物同结构）。
    theme = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T">'
             '<a:themeElements><a:clrScheme name="T">'
             '<a:dk1><a:srgbClr val="0F172A"/></a:dk1>'
             '<a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>'
             '<a:dk2><a:srgbClr val="64748B"/></a:dk2>'
             '<a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>'
             '<a:accent1><a:srgbClr val="0F766E"/></a:accent1>'
             '<a:accent2><a:srgbClr val="D97706"/></a:accent2>'
             '<a:accent3><a:srgbClr val="7C3AED"/></a:accent3>'
             '<a:accent4><a:srgbClr val="3B82A0"/></a:accent4>'
             '<a:accent5><a:srgbClr val="B94A55"/></a:accent5>'
             '<a:accent6><a:srgbClr val="0D9488"/></a:accent6>'
             '<a:hlink><a:srgbClr val="0891B2"/></a:hlink>'
             '<a:folHlink><a:srgbClr val="64748B"/></a:folHlink>'
             '</a:clrScheme><a:fontScheme name="T">'
             '<a:majorFont><a:latin typeface="Arial"/><a:ea typeface="微软雅黑"/>'
             '<a:cs typeface=""/></a:majorFont>'
             '<a:minorFont><a:latin typeface="Arial"/><a:ea typeface="微软雅黑"/>'
             '<a:cs typeface=""/></a:minorFont></a:fontScheme>'
             '<a:fmtScheme name="T"><a:fillStyleLst/>'
             '<a:lnStyleLst/><a:effectStyleLst/><a:bgFillStyleLst/>'
             '</a:fmtScheme></a:themeElements></a:theme>')
    # 三个带纯主题色填充的方框（用 a:solidFill/a:schemeClr）；a:prstGeom 用 rect。
    def scheme_sp(sid, name, x, y, cx, cy, scheme, text=""):
        run = (f'<a:r><a:rPr lang="en-US" sz="1400"><a:solidFill>'
               f'<a:schemeClr val="{scheme}"/></a:solidFill>'
               f'<a:latin typeface="Arial"/><a:ea typeface="微软雅黑"/></a:rPr>'
               f'<a:t>{text}</a:t></a:r>') if text else ""
        return (f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{name}"/><p:cNvSpPr/>'
                f'<p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/>'
                f'<a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
                f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
                f'<a:solidFill><a:schemeClr val="{scheme}"/></a:solidFill></p:spPr>'
                f'<p:txBody><a:bodyPr/><a:lstStyle/><a:p>{run}</a:p></p:txBody></p:sp>')
    shapes = (scheme_sp(2, "a1", 914400, 914400, 1371600, 1371600, "accent1")
              + scheme_sp(3, "a2", 2286000, 914400, 1371600, 1371600, "accent2")
              + scheme_sp(4, "a3", 3657600, 914400, 1371600, 1371600, "accent3")
              + _sp(5, "body", 914400, 3200400, 4114800, 914400, "说明文字"))
    build_deck(p, [{"shapes": shapes}])
    # 手工补 theme1.xml（build_deck 不带主题；G 系检查不依赖它，palette 映射需要它）
    with zipfile.ZipFile(p, "r") as zin:
        items = {n: zin.read(n) for n in zin.namelist()}
    items["ppt/theme/theme1.xml"] = theme.encode("utf-8")
    with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as zout:
        for n, data in items.items():
            zout.writestr(n, data)
    r = run_qa(p)
    pal = r["deck"]["palette"]
    check("T11a schemeClr 被解析成主题 hex（不同色 ≥3，不再只有字面量）",
          pal["distinct"] >= 3,
          f"distinct={pal['distinct']} top={[t['color'] for t in pal['top']][:5]}")
    check("T11b 三个 accent 都出现在 top 里（0F766E/D97706/7C3AED）",
          {"0F766E", "D97706", "7C3AED"} <= {t["color"] for t in pal["top"]},
          str([t["color"] for t in pal["top"]]))

    # 反例：纯字面量 srgbClr 仍应按老逻辑统计（不因改造丢字面量）
    p2 = _FIXTURES / "t11_palette_srgb.pptx"
    def srgb_sp(sid, name, x, y, cx, cy, hexv):
        return (f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{name}"/><p:cNvSpPr/>'
                f'<p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/>'
                f'<a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
                f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
                f'<a:solidFill><a:srgbClr val="{hexv}"/></a:solidFill></p:spPr>'
                f'<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>')
    shapes2 = (srgb_sp(2, "s1", 914400, 914400, 1371600, 1371600, "112233")
               + srgb_sp(3, "s2", 2286000, 914400, 1371600, 1371600, "445566"))
    build_deck(p2, [{"shapes": shapes2}])
    r2 = run_qa(p2)
    pal2 = r2["deck"]["palette"]
    check("T11c 纯 srgbClr 仍被统计（112233/445566）",
          {"112233", "445566"} <= {t["color"] for t in pal2["top"]},
          str([t["color"] for t in pal2["top"]]))

    # T11d 边界：纯中性四色（黑/白/灰/浅灰）也能 distinct≥3、max_share<50%，
    # 但没有任何强调色 —— 证明 distinct 不是「强调色数量」，palette 只是信息性提示。
    p3 = _FIXTURES / "t11_palette_neutral.pptx"
    shapes3 = (srgb_sp(2, "n1", 914400, 914400, 1371600, 1371600, "000000")
               + srgb_sp(3, "n2", 2286000, 914400, 1371600, 1371600, "FFFFFF")
               + srgb_sp(4, "n3", 3657600, 914400, 1371600, 1371600, "808080")
               + srgb_sp(5, "n4", 5029200, 914400, 1371600, 1371600, "CCCCCC"))
    build_deck(p3, [{"shapes": shapes3}])
    r3 = run_qa(p3)
    pal3 = r3["deck"]["palette"]
    check("T11d 纯中性四色也能 distinct≥3/单色<50%（distinct≠强调色数量）",
          pal3["distinct"] >= 3 and pal3["max_share"] < 0.5,
          f"distinct={pal3['distinct']} max_share={pal3['max_share']}")
    check("T11e palette 标注为信息性提示（kind=info，不是门禁）",
          pal3.get("kind") == "info" and bool(pal3.get("note")),
          f"kind={pal3.get('kind')} note={pal3.get('note')!r}")


def main():
    _FIXTURES.mkdir(parents=True, exist_ok=True)
    print(f"fixture 目录: {_FIXTURES}")
    t1_g10_degenerate()
    t2_g10_exemptions()
    t3_g11_notes()
    t4_g11_body()
    t5_g11_no_false_positive()
    t6_g11_fraction_norm()
    t7_g6_decor()
    t8_real_regression()
    t10_g12_truth_recompute()
    t11_palette_scheme()
    print()
    if _FAILURES:
        print(f"SELFTEST FAIL：{len(_FAILURES)} 项未过：{_FAILURES}")
        return 1
    print("SELFTEST PASS：全部用例通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())