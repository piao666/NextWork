#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""apply-signature.py —— 把 signature 的页面几何写进 docx 的 sectPr。

为什么需要这一步
----------------
S3（office-base/s3/convert.mjs）的纸张与页边距是**写死的**：
    A4 11906×16838 twips，页边距 1440/1440/1797/1797，页眉 850，页脚 992
→ 版心恒为 8312×13958 twips（146.61×246.20mm）。

而公文（GB/T 9704）要求 37/35/28/26mm、版心 156×225mm；标书通常要左边距
≥28mm。HTML 层没有任何通道能影响页边距（引擎不读 CSS 的 @page），所以只能在
转换之后改 sectPr。这就是本脚本存在的唯一理由。

边界
----
- 只改 `w:pgSz` 与 `w:pgMar` 的数值属性，**不动内容、不动样式、不动分节**
- 只处理「全文只有一个 sectPr」的情形（引擎输出就是这种）；多于一个直接报错，
  不猜用户想改哪一节
- 改完自动重跑三道门禁（normalize → validate → content_assert），全绿才算成功
- 不依赖 python-docx（它会静默丢元素）；只用 lxml

用法
----
    python apply-signature.py <in.docx> <out.docx> --signature gongwen
    python apply-signature.py <in.docx> <out.docx> --signature gongwen --no-gates
    python apply-signature.py <in.docx> <out.docx> --margins 37,35,28,26

--signature 取 office-routing/signatures/<id>.json（general-doc / contract /
bid / gongwen）。--margins 是临时覆盖，顺序上,下,左,右（mm）。
"""

import argparse
import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path

from lxml import etree

HERE = Path(__file__).resolve().parent
SKILL_DIR = HERE.parent                     # SKILLs/office-routing
SKILLS_ROOT = SKILL_DIR.parent              # SKILLs
OFFICE_BASE = SKILLS_ROOT / "office-base"

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = "{%s}" % W_NS
TWIP_PER_MM = 1440 / 25.4

SIGNATURE_DIR = SKILL_DIR / "signatures"


def mm2twip(mm: float) -> int:
    return int(round(float(mm) * TWIP_PER_MM))


def twip2mm(v: int) -> float:
    return round(int(v) / TWIP_PER_MM, 2)


def load_signature(sig_id: str) -> dict:
    path = SIGNATURE_DIR / f"{sig_id}.json"
    if not path.is_file():
        raise SystemExit(f"找不到 signature：{path}")
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def resolve_geometry(sig: dict, margins_override: str | None) -> dict:
    """返回 twips 口径的几何：page_w/h、top/bottom/left/right/header/footer。"""
    page = sig.get("page") or {}
    m = sig.get("margins") or {}
    geo = {
        "page_w": int(page.get("widthTwips") or 11906),
        "page_h": int(page.get("heightTwips") or 16838),
        "top": int(m.get("topTwips") or 1440),
        "bottom": int(m.get("bottomTwips") or 1440),
        "left": int(m.get("leftTwips") or 1797),
        "right": int(m.get("rightTwips") or 1797),
        "header": int(m.get("headerTwips") or 850),
        "footer": int(m.get("footerTwips") or 992),
    }
    if margins_override:
        parts = [p.strip() for p in margins_override.split(",")]
        if len(parts) != 4:
            raise SystemExit("--margins 需要 4 个数：上,下,左,右（mm）")
        top, bottom, left, right = (mm2twip(float(p)) for p in parts)
        geo.update({"top": top, "bottom": bottom, "left": left, "right": right})
    return geo


def patch_sectpr(document_xml: bytes, geo: dict) -> tuple[bytes, dict]:
    """改 pgSz / pgMar 数值；返回新 XML 与实际写入值。"""
    root = etree.fromstring(document_xml)
    sect_prs = root.findall(".//" + W + "sectPr")
    # 排除段落属性里的 sectPr（分节符），只认 body 直属的那一个
    body = root.find(W + "body")
    body_sectprs = [el for el in body.findall(W + "sectPr")] if body is not None else []
    if len(sect_prs) > 1 and not body_sectprs:
        raise SystemExit(
            f"文档含 {len(sect_prs)} 个 sectPr（分节符），本脚本只处理单一节；"
            "请人工确认要改哪一节。"
        )
    sect = body_sectprs[0] if body_sectprs else (sect_prs[0] if sect_prs else None)
    if sect is None:
        raise SystemExit("文档没有 sectPr，无法写页面几何。请确认输入是 convert.mjs 的产物。")

    pg_sz = sect.find(W + "pgSz")
    if pg_sz is None:
        pg_sz = etree.SubElement(sect, W + "pgSz")
        # pgSz 在 sectPr 里必须排在 pgMar 之前（XSD sequence）
        sect.remove(pg_sz)
        sect.insert(0, pg_sz)
    pg_sz.set(W + "w", str(geo["page_w"]))
    pg_sz.set(W + "h", str(geo["page_h"]))

    pg_mar = sect.find(W + "pgMar")
    if pg_mar is None:
        pg_mar = etree.SubElement(sect, W + "pgMar")
    for key in ("top", "bottom", "left", "right", "header", "footer"):
        pg_mar.set(W + key, str(geo[key]))

    out = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    return out, geo


def rezip(src: Path, dst: Path, replace_name: str, new_bytes: bytes) -> None:
    """逐条目覆写；绝不调 remove（JSZip 的 remove('word/') 会递归删光）。"""
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            if info.filename.endswith("/"):
                continue
            data = new_bytes if info.filename == replace_name else zin.read(info.filename)
            zout.writestr(info, data)


def run_gate(name: str, script: Path, args: list[str]) -> tuple[int, str]:
    py = os.environ.get("PYTHON") or sys.executable
    proc = subprocess.run(
        [py, str(script), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def main() -> int:
    ap = argparse.ArgumentParser(description="把 signature 的页面几何写进 docx 的 sectPr")
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--signature", required=True,
                    help="signature id：general-doc / contract / bid / gongwen")
    ap.add_argument("--margins", default=None,
                    help="临时覆盖页边距：上,下,左,右（mm）")
    ap.add_argument("--no-gates", action="store_true", help="跳过后续三道门禁（仅调试用）")
    ap.add_argument("--base-dir", default=str(OFFICE_BASE), help="office-base 目录")
    args = ap.parse_args()

    src = Path(args.input).resolve()
    dst = Path(args.output).resolve()
    if not src.is_file():
        print(f"输入不存在：{src}", file=sys.stderr)
        return 2

    sig = load_signature(args.signature)
    geo = resolve_geometry(sig, args.margins)

    with zipfile.ZipFile(src) as z:
        if "word/document.xml" not in z.namelist():
            print("不是有效的 docx：缺 word/document.xml", file=sys.stderr)
            return 2
        doc = z.read("word/document.xml")

    patched, applied = patch_sectpr(doc, geo)
    tmp = dst.with_name(dst.stem + ".pre-gate.docx")
    rezip(src, tmp, "word/document.xml", patched)

    base = Path(args.base_dir)
    gates = [
        ("normalize", base / "normalize_ooxml.py", [str(tmp), str(dst)]),
        ("validate", base / "validate.py", [str(dst)]),
        ("content_assert", base / "content_assert.py", [str(dst)]),
    ]
    results = []
    if args.no_gates:
        os.replace(tmp, dst)
    else:
        norm_ok = False
        for name, script, argv in gates:
            if not script.is_file():
                print(f"门禁脚本缺失：{script}", file=sys.stderr)
                tmp.unlink(missing_ok=True)
                return 2
            code, out = run_gate(name, script, argv)
            results.append({"gate": name, "exit": code, "out": out.strip().splitlines()[-1:] })
            if name == "normalize":
                norm_ok = code == 0
                tmp.unlink(missing_ok=True)   # normalize 的产物就是 dst
                if code != 0:
                    break
                continue
            if code != 0:
                break
        if not norm_ok:
            print(json.dumps({"ok": False, "results": results}, ensure_ascii=False), file=sys.stderr)
            return 1

    text_w = applied["page_w"] - applied["left"] - applied["right"]
    text_h = applied["page_h"] - applied["top"] - applied["bottom"]
    print(json.dumps({
        "ok": all(r["exit"] == 0 for r in results) if results else True,
        "signature": args.signature,
        "output": str(dst),
        "pageMm": [twip2mm(applied["page_w"]), twip2mm(applied["page_h"])],
        "marginsMm": {
            "top": twip2mm(applied["top"]), "bottom": twip2mm(applied["bottom"]),
            "left": twip2mm(applied["left"]), "right": twip2mm(applied["right"]),
        },
        "textBoxMm": [twip2mm(text_w), twip2mm(text_h)],
        "gates": results,
    }, ensure_ascii=False))
    return 0 if (not results or all(r["exit"] == 0 for r in results)) else 1


if __name__ == "__main__":
    sys.exit(main())