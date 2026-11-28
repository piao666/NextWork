# -*- coding: utf-8 -*-
"""冻结点实测样本生成器（方案 §7.1 硬约束 3：暂定档须实测回写）。

产出两组梯度样本 + manifest.json：
  sheet/  真实数据 xlsx（openpyxl，文本+数字+公式，压缩率贴近真实业务表）
          0.5 / 1 / 2 / 4 / 6 / 7.5 / 8.5 / 12 / 16 MB（磁盘字节）
  slides/ 真实 pptx（python-pptx，文字+形状+噪声 PNG 图片）
          0.5 / 1 / 2 / 4 / 6 / 7.5 MB（8MB 压缩闸以下）
          展开闸对抗样本不落盘，由 tests/slidesExpansionProbe.test.ts 现场构造。

用法（客户端随包 Python，openpyxl/python-pptx/Pillow 全有）：
  resources\\python-win\\python.exe scripts\\office-freeze-probe\\gen_samples.py [sheet|slides|all] [输出目录]

输出目录默认 output/freeze-test/。**output/ 是 dev 运行时目录可能被清**，
长期保存请显式指向持久目录，例如：
  ... gen_samples.py all E:/N-log/out/workbuddy_out/office-probe/freeze-test

注意：样本目录必须在 vite 的 watch 忽略范围内（vite.config.ts 已忽略
output/freeze-test/**），否则 Electron 打开样本瞬间持锁、watcher 触碰即 EBUSY
崩掉整个 dev server。换输出目录时同步加忽略项。
"""
import io
import json
import random
import sys
import zipfile
from pathlib import Path

MB = 1024 * 1024

# ---------------------------------------------------------------- sheet ----

def sheet_bytes(target_mb: float) -> bytes:
    """按目标磁盘体积造真实感数据表：中文文本列 + 数字列 + 公式列。

    先造一批行测压缩率，再按比率放大行数逼近目标；最后微调尾部行数。
    """
    import openpyxl

    rng = random.Random(42)
    words = ["华东区", "华南区", "华北区", "西南区", "渠道复盘", "季度汇总",
             "毛利率", "销售额", "单价明细", "库存周转", "应收账款", "同比增长"]

    def build(rows: int) -> bytes:
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "销售明细"
        ws.append(["区域", "产品", "销量", "销售额", "单价", "备注"])
        for i in range(rows):
            r = i + 2
            ws.append([
                rng.choice(words),
                f"{rng.choice(words)}-{rng.randint(1000, 9999)}",
                rng.randint(1, 5000),
                round(rng.uniform(100, 99999), 2),
                f"=IFERROR(D{r}/C{r},\"\")",
                " ".join(rng.choices(words, k=3)),
            ])
        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue()

    probe = build(2000)
    per_row = len(probe) / 2000
    rows = int(target_mb * MB / per_row)
    data = build(rows)
    # 二次逼近（压缩率随行数略有变化）
    for _ in range(3):
        ratio = target_mb * MB / len(data)
        if 0.97 <= ratio <= 1.03:
            break
        rows = max(100, int(rows * ratio))
        data = build(rows)
    return data, rows


# --------------------------------------------------------------- slides ----

def noise_png(w: int, h: int, seed: int) -> bytes:
    """噪声图：deflate 压不动，磁盘体积≈展开体积，贴近真实照片型 deck。"""
    from PIL import Image
    rng = random.Random(seed)
    img = Image.frombytes("RGB", (w, h), bytes(rng.getrandbits(8) for _ in range(w * h * 3)))
    buf = io.BytesIO()
    img.save(buf, "PNG", compress_level=1)
    return buf.getvalue()


def slides_bytes(target_mb: float):
    """文字+形状+每页一张噪声图的 deck，逼近目标磁盘体积。"""
    from pptx import Presentation
    from pptx.util import Inches, Pt

    rng = random.Random(7)
    # 先造 4 页样本测每页成本
    def build(n: int, img_wh: int) -> bytes:
        prs = Presentation()
        blank = prs.slide_layouts[6]
        for i in range(n):
            slide = prs.slides.add_slide(blank)
            tb = slide.shapes.add_textbox(Inches(0.5), Inches(0.3), Inches(8), Inches(1))
            tb.text_frame.text = f"第 {i + 1} 页 · 渠道复盘 · " + " ".join(
                rng.choice(["增长", "回落", "持平", "放量", "收缩"]) for _ in range(8))
            for j in range(6):
                box = slide.shapes.add_textbox(Inches(0.5 + (j % 3) * 3), Inches(1.5 + (j // 3) * 1.2),
                                               Inches(2.8), Inches(1))
                box.text_frame.text = "\n".join(
                    f"指标{j}-{k}: {rng.randint(100, 99999)}" for k in range(4))
            slide.shapes.add_picture(io.BytesIO(noise_png(img_wh, img_wh, seed=i)),
                                     Inches(6.5), Inches(4.2), Inches(3), Inches(3))
        buf = io.BytesIO()
        prs.save(buf)
        return buf.getvalue()

    # 每页一张噪声 PNG（压不动，磁盘≈展开）。图片边长随目标体积缩放，
    # 使小目标也能落在 1 页上而不被固定包开销顶穿。
    # 经验：480×480 ≈ 720KB/页；边长与体积近似平方根关系。
    img_wh = max(160, min(640, int(480 * (target_mb / 0.72) ** 0.5)))
    probe = build(2, img_wh)
    fixed = 30 * 1024
    per_slide = max(1, (len(probe) - fixed) / 2)
    n = max(1, round((target_mb * MB - fixed) / per_slide))
    data = build(n, img_wh)
    for _ in range(4):
        ratio = (target_mb * MB - fixed) / max(1, len(data) - fixed)
        if 0.90 <= ratio <= 1.10:
            break
        n = max(1, round(n * ratio))
        data = build(n, img_wh)
    return data, n


# ----------------------------------------------------------------- main ----

def expanded_facts(path: Path):
    with zipfile.ZipFile(path) as z:
        infos = z.infolist()
        return {"parts": len(infos), "expanded_bytes": sum(i.file_size for i in infos)}


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else "all"  # sheet | slides | all
    out_root = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else Path("output/freeze-test").resolve()
    out_root.mkdir(parents=True, exist_ok=True)
    manifest_path = out_root / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {
        "generated_by": "gen_samples.py", "samples": []}
    sheet_dir = out_root / "sheet"
    slides_dir = out_root / "slides"
    sheet_dir.mkdir(exist_ok=True)
    slides_dir.mkdir(exist_ok=True)

    for target in ([0.5, 1, 2, 4, 6, 7.5, 8.5, 12, 16] if only in ("all", "sheet") else []):
        data, rows = sheet_bytes(target)
        name = f"sheet_{target:g}MB.xlsx"
        p = sheet_dir / name
        p.write_bytes(data)
        facts = expanded_facts(p)
        entry = {"file": f"sheet/{name}", "format": "sheet", "target_mb": target,
                 "disk_bytes": len(data), "rows": rows, **facts,
                 "gate_expect": "edit-ok" if len(data) <= 8 * MB else "TooLarge(压缩闸)"}
        manifest["samples"] = [s for s in manifest["samples"] if s["file"] != entry["file"]] + [entry]
        print(f"[sheet] {name}: disk={len(data)/MB:.2f}MB rows={rows} "
              f"expanded={facts['expanded_bytes']/MB:.1f}MB parts={facts['parts']}")

    for target in ([0.5, 1, 2, 4, 6, 7.5] if only in ("all", "slides") else []):
        data, n = slides_bytes(target)
        name = f"slides_{target:g}MB.pptx"
        p = slides_dir / name
        p.write_bytes(data)
        facts = expanded_facts(p)
        entry = {"file": f"slides/{name}", "format": "slides", "target_mb": target,
                 "disk_bytes": len(data), "slides": n, **facts,
                 "gate_expect": "edit-ok" if len(data) <= 8 * MB else "TooLarge(压缩闸)"}
        manifest["samples"] = [s for s in manifest["samples"] if s["file"] != entry["file"]] + [entry]
        print(f"[slides] {name}: disk={len(data)/MB:.2f}MB slides={n} "
              f"expanded={facts['expanded_bytes']/MB:.1f}MB parts={facts['parts']}")

    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2),
                             encoding="utf-8")
    print(f"\nmanifest.json written to {manifest_path}: {len(manifest['samples'])} samples")


if __name__ == "__main__":
    sys.exit(main())