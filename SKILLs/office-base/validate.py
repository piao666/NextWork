"""
Command line tool to validate Office document XML files against XSD schemas and tracked changes.

Usage:
    python validate.py <path> [--original <original_file>] [--auto-repair] [--author NAME]

The first argument can be either:
- An unpacked directory containing the Office document XML files
- A packed Office file (.docx/.pptx/.xlsx or .dotx/.potx/.xltx template) which will be unpacked to a temp directory

Auto-repair fixes:
- paraId/durableId values that exceed OOXML limits
- Missing xml:space="preserve" on w:t elements with whitespace

Local modifications (Apache-2.0 §4b), vs upstream skills/docx/scripts/office/validate.py:
- 前置插入 vendor/ 到 sys.path，使 defusedxml 从本目录随包版本加载，
  不再依赖目标机 pip 安装。位置由本文件自身路径推导，与 CWD 无关。
- family 为 xlsx 时改为执行 XML 良构检查并明示「未做 XSD 校验」
  （上游直接 sys.exit(0)，等同于不做任何检查）。
- 新增 .pdf 分支：PDF 不属 OOXML，仅做文件头/尾部标记健全性检查并明示。
其余逻辑与上游保持一致。
"""

import argparse
import shlex
import sys
import tempfile
import zipfile
from pathlib import Path

# --- Local modification: 随包 vendored defusedxml -------------------------
_HERE = Path(__file__).resolve().parent
_VENDOR = _HERE / "vendor"
if _VENDOR.is_dir() and str(_VENDOR) not in sys.path:
    sys.path.insert(0, str(_VENDOR))
# --- Local modification (2026-11-26, 核验方): Windows embeddable Python（_pth 模式）
# 不把脚本目录加入 sys.path，也忽略 PYTHONPATH，导致 `from helpers import ...` 失败。
# 显式前置自身目录，使本入口在两份客户端运行时下都可直连（无需 -c 引导包装）。
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))
# -------------------------------------------------------------------------

import defusedxml.ElementTree as ET
from defusedxml.common import DefusedXmlException

from helpers import OOXML_FAMILY, folder_entries, rezip, safe_extract
from validators import DOCXSchemaValidator, PPTXSchemaValidator, RedliningValidator

WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def _as_argument(path: Path) -> str:
    name = str(path)
    return shlex.quote("./" + name if name.startswith("-") else name)


def _count(folders: list[str]) -> str:
    return "1 folder entry" if len(folders) == 1 else f"{len(folders)} folder entries"


def _fail(message: str):
    print(f"Error: {message}", file=sys.stderr)
    sys.exit(2)


def _unpack(package: Path, dest: Path):
    try:
        with zipfile.ZipFile(package, "r") as zf:
            safe_extract(zf, dest)
    except Exception as e:  
        _fail(f"cannot unpack {package}: {e}")


def _has_tracked_changes(unpacked_dir: Path) -> bool:
    document = unpacked_dir / "word" / "document.xml"
    if not document.is_file():
        return False
    try:
        root = ET.parse(document).getroot()
    except (ET.ParseError, DefusedXmlException):
        return False  
    tracked = {f"{{{WORD_NS}}}ins", f"{{{WORD_NS}}}del"}
    return any(elem.tag in tracked for elem in root.iter())


# --- Local modification: xlsx / pdf 的降级检查 -----------------------------
def _check_xml_wellformed(unpacked_dir: Path) -> bool:
    """对解包目录内全部 *.xml / *.rels 做良构检查，返回是否全通过。

    仅覆盖良构性，不涉及 XSD、关系完整性或修复。供 xlsx 分支使用
    （本目录不含 sml.xsd 的校验器实现路径，不做伪 XSD 校验）。
    """
    import lxml.etree

    files = sorted(
        [p for pat in ("*.xml", "*.rels") for p in unpacked_dir.rglob(pat)]
    )
    if not files:
        print("  Warning: no XML parts found in package")
        return False

    bad = 0
    for p in files:
        try:
            lxml.etree.parse(str(p))
        except lxml.etree.XMLSyntaxError as e:
            bad += 1
            print(f"  {p.relative_to(unpacked_dir)}: Line {e.lineno}: {e.msg}")
        except Exception as e:
            bad += 1
            print(f"  {p.relative_to(unpacked_dir)}: {type(e).__name__}: {e}")

    print(f"  XML well-formedness: {len(files) - bad}/{len(files)} parts OK")
    return bad == 0


def _validate_pdf_wellformed(path: Path) -> int:
    """PDF 健全性最低检查：%PDF- 头 + %%EOF 尾。返回退出码。

    明示这不是 PDF 结构/A 级合规校验，只挡截断文件与伪装扩展名。
    """
    print(
        "NOTE: PDF is not an OOXML format. No XSD validation applies. "
        "Only the %PDF- header and %%EOF trailer are checked below."
    )
    try:
        data = path.read_bytes()
    except OSError as e:
        _fail(f"cannot read {path}: {e}")

    problems = []
    if not data.startswith(b"%PDF-"):
        problems.append("missing %PDF- header")
    if b"%%EOF" not in data[-2048:]:
        problems.append("missing %%EOF trailer in last 2KB (file may be truncated)")
    ver = data[5:8].decode("ascii", "replace") if data.startswith(b"%PDF-") else "?"

    for p in problems:
        print(f"  - {p}")
    if problems:
        print(f"FAILED - {path.name} is not a structurally sound PDF (version tag: {ver})")
        return 1
    print(f"  PDF header/trailer OK (version {ver}, {len(data)} bytes)")
    print("All validations PASSED!")
    return 0
# -------------------------------------------------------------------------


def main():
    # nextclaw-mod 2026-12-02: GBK 控制台打印中文结果会 UnicodeEncodeError 假失败，统一 UTF-8。
    for _s in (sys.stdout, sys.stderr):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="Validate Office document XML files")
    parser.add_argument(
        "path",
        help="Path to unpacked directory or packed Office file "
             "(.docx/.pptx/.xlsx or .dotx/.potx/.xltx; .pdf gets a "
             "header/trailer-only check)",
    )
    parser.add_argument(
        "--original",
        required=False,
        default=None,
        help="Path to original file (.docx/.pptx/.xlsx or .dotx/.potx/.xltx). If omitted, all XSD errors are reported and redlining validation is skipped.",
    )
    parser.add_argument(
        "-v",
        "--verbose",
        action="store_true",
        help="Enable verbose output",
    )
    parser.add_argument(
        "--auto-repair",
        action="store_true",
        help="Automatically repair common issues (hex IDs, whitespace preservation). "
        "Modifies the input in place: repairs to a packed file are written back to it.",
    )
    parser.add_argument(
        "--author",
        default=None,
        help="The name you are redlining under. Passing it turns on the "
        "tracked-change check: any text differing from --original without a "
        "<w:ins>/<w:del> recording it is reported. Untracked edits carry no "
        "author, so the check covers them whoever made them — the name marks "
        "the run as redlining work and is not used to filter. Requires "
        "--original; docx only.",
    )
    args = parser.parse_args()

    if args.author is not None and not args.original:
        _fail("--author requires --original")

    path = Path(args.path)
    if not path.exists():
        _fail(f"{path} does not exist")

    original_file = None
    if args.original:
        original_file = Path(args.original)
        if not original_file.is_file():
            _fail(f"{original_file} is not a file")
        if original_file.suffix.lower() not in OOXML_FAMILY:
            _fail(f"{original_file} must be one of: {', '.join(sorted(OOXML_FAMILY))}")
        with tempfile.TemporaryDirectory() as scratch:
            _unpack(original_file, Path(scratch))

    family = OOXML_FAMILY.get((original_file or path).suffix.lower())

    # --- Local modification: PDF 与未知 OOXML 家族的显式处理 -------------
    if family is None and path.suffix.lower() == ".pdf":
        sys.exit(_validate_pdf_wellformed(path))
    # -------------------------------------------------------------------

    if family is None:
        _fail(
            f"Cannot determine file type from {path}. Use --original or provide one of: {', '.join(sorted(OOXML_FAMILY))}."
        )

    if args.author is not None and family != "docx":
        _fail(f"--author only applies to docx files, not {family}")

    packed_file = None
    temp_dir_ctx = None
    if path.is_file() and path.suffix.lower() in OOXML_FAMILY:
        packed_file = path
        temp_dir_ctx = tempfile.TemporaryDirectory()
        unpacked_dir = Path(temp_dir_ctx.name)
        _unpack(path, unpacked_dir)
    else:
        if not path.is_dir():
            _fail(f"{path} is not a directory or Office file")
        unpacked_dir = path

    match family:
        case "docx":
            validators = [
                DOCXSchemaValidator(unpacked_dir, original_file, verbose=args.verbose),
            ]
            if args.author is not None:
                validators.append(
                    RedliningValidator(unpacked_dir, original_file, verbose=args.verbose)  
                )
            elif original_file and _has_tracked_changes(unpacked_dir):
                print(
                    "Note: this document has tracked changes; they were not "
                    "checked against the original (pass --author to check)."
                )
        case "pptx":
            validators = [
                PPTXSchemaValidator(unpacked_dir, original_file, verbose=args.verbose),
            ]
        case "xlsx":
            # --- Local modification: 改做 XML 良构检查并明示范围 -----------
            # nextclaw-mod 2026-11-27：原文案指向 xlsx 技能的 recalc.py，但本机无
            # LibreOffice/soffice，该脚本执行必然失败（死路）。改为指向公式重算章节
            # 的读回自检替代，避免调用方照着去跑一条必定报错的命令。
            exts = ", ".join(k for k, v in sorted(OOXML_FAMILY.items()) if v == "xlsx")
            print(
                f"NOTE: XSD schema validation is NOT performed for xlsx-family files "
                f"({exts}). Only XML well-formedness is checked below. "
                "Formula-error checking is NOT available here: the xlsx skill's "
                "recalc.py requires LibreOffice/soffice, which is not installed and "
                "cannot be installed on this host. See the xlsx skill's "
                "formula-recalculation section for the read-back self-check that "
                "replaces it (assert on formula strings, not cached values)."
            )
            ok = _check_xml_wellformed(unpacked_dir)
            if temp_dir_ctx is not None:
                temp_dir_ctx.cleanup()
            print("All validations PASSED!" if ok else "FAILED - XML well-formedness errors found")
            sys.exit(0 if ok else 1)
            # -------------------------------------------------------------
        case _:
            print(f"Error: Validation not supported for file type {family}")
            sys.exit(1)

    folders = folder_entries(packed_file) if packed_file is not None else []

    unsaved_repairs = 0
    if args.auto_repair:
        total_repairs = sum(v.repair() for v in validators)
        if total_repairs:
            print(f"Auto-repaired {total_repairs} issue(s)")
        if packed_file is not None and (total_repairs or folders):
            try:
                rezip(unpacked_dir, packed_file)
            except OSError as e:
                unsaved_repairs = total_repairs
                left = []
                if total_repairs:
                    left.append(f"{total_repairs} repair(s) not saved")
                if folders:
                    left.append(f"{_count(folders)} in its ZIP")
                print(f"Could not write {packed_file} ({e.strerror or e}): it is as it was, "
                      f"with {' and '.join(left)}. Run --auto-repair on a copy in a folder "
                      "you can write to.")
            else:
                if folders:
                    print(f"Removed {_count(folders)} from the ZIP")
                print(f"Wrote repaired file to {packed_file}")
    elif folders:
        print(
            f"Note: {_count(folders)} in the ZIP. Such files have failed to open or co-edit "
            f"through a cloud service. Remove them: zip -dq {_as_argument(packed_file)} '*/'"
        )

    success = all([v.validate() for v in validators])

    if unsaved_repairs:
        print(f"FAILED - {packed_file} was not rewritten and still has the {unsaved_repairs} "
              "issue(s) repaired above; the checks ran on a repaired copy")
        success = False

    if temp_dir_ctx is not None:
        temp_dir_ctx.cleanup()

    if success:
        print("All validations PASSED!")

    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
