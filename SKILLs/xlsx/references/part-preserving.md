# 保 part 重写：多 sheet 编辑的实现细节

> **本文是 `xlsx/SKILL.md` 的附录，不是独立规则。**
> 主文档里「不动原始数据」「全 part 扫描」「改已有 xlsx：先探查，再动手」三节是**判据**；
> 本文只是那三条判据在「需要改多个 sheet」时的**具体实现代码**。
>
> **什么时候要读本文**：判断出必须保住 WPS 私有部件（`xl/cellimages.xml` / DISPIMG /
> drawings / charts）而 `openpyxl` 保存会全量重写丢它们时。
> 只改一个 sheet、且原文件没有私有部件时，**不需要**读本文——用 `openpyxl` 正常读写即可。
>
> 判据以主文档为准；本文若与主文档冲突，以主文档为准。

---

## 为什么不能直接 `wb.save()`

`openpyxl` 保存是**全量重写**：它只写自己认识的 part，其余原样丢弃。
WPS 的表格图片机制（DISPIMG → 全局 `xl/cellimages.xml`）不在它的认知范围，
保存后该 part 整个消失，单元格图片全部退化成 `#NAME?`。

所以要绕开 `openpyxl` 的保存，**以原文件为 zip 底，只替换需要改的 part 字节，
其余 part 原样复制（连 `ZipInfo` 元数据一起）**。

## 核心函数

```python
import zipfile
from copy import deepcopy
from pathlib import Path


def write_package(base: Path, output: Path, replacements: dict[str, bytes]) -> None:
    """以 base 为底包，用 replacements 覆盖指定 part，其余字节原样复制。

    replacements 里不存在于 base 的 key 视为新增 part。
    """
    if output.exists():
        raise FileExistsError(f"拒绝覆盖已有交付文件: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(base, "r") as zin, \
         zipfile.ZipFile(output, "w", allowZip64=True) as zout:
        original = set(zin.namelist())
        for info in zin.infolist():
            # 关键：复用原 ZipInfo，保留时间戳 / 压缩方式 / 属性。
            # 用 writestr(name, data) 会重置元数据，某些校验器会因此报「包损坏」。
            zout.writestr(
                deepcopy(info),
                replacements.get(info.filename, zin.read(info.filename)),
            )
        for name, data in replacements.items():
            if name not in original:          # 新增 part
                zout.writestr(name, data, compress_type=zipfile.ZIP_DEFLATED)
```

## 为什么必须这样写（每条都是实测踩出来的）

| 做法 | 后果 |
|---|---|
| `openpyxl.load_workbook()` + `wb.save()` | `xl/cellimages.xml` 整个 part 消失，DISPIMG 全部退化成 `#NAME?`，图片归零 |
| `zipfile.ZipFile(...).writestr(name, data)` | 元数据被重置，部分校验器判「包损坏」；必须传 `ZipInfo` 对象 |
| 用 `shutil.copy` 复制整包再改 | 无法只改单个 part，只能整包重写 |
| 自己用 PowerShell `System.IO.Compression` 拆包 | **明令禁止**：手工会丢样式 / 公式缓存 |

## 新增 sheet 时要动的 part 清单

少一个就打不开或丢内容：

```
[Content_Types].xml                  # 新增 sheet 必须声明 Override，否则 Excel 报错
xl/workbook.xml                      # <sheets> 加 <sheet name sheetId r:id>
xl/_rels/workbook.xml.rels           # 加 relationship 指向新 sheet
xl/worksheets/sheetN.xml             # 新 sheet 本体
xl/worksheets/_rels/sheetN.xml.rels  # 若新 sheet 有 drawing，指向它
xl/drawings/drawingN.xml             # 图表锚点（复制原 drawing 改引用）
xl/drawings/_rels/drawingN.xml.rels  # 指向 chart
xl/charts/chartN.xml                 # 图表本体
xl/styles.xml                        # 新单元格样式（如汇总行的数字格式）
```

## 三条硬纪律

1. **改哪个 part 就只放哪个进 `replacements`。**
   不要为了省事把「读出来又写回去」的 part 塞进去——字节相同也白占，还会掩盖真实变更范围。
   （实测的一次正确粒度：某轮 R2→R3 只动了 4 个 part —
   `workbook.xml` / `sheet3.xml` / `sheet4.xml` / `chart2.xml`。）

2. **公式的 `<v>` 缓存必须一起写。**
   zip 级替换不经过 Excel 计算引擎，只写 `<f>` 不写 `<v>`，
   `data_only=True` 读出来是 `None`，预览器全部空白。要么自己算好填 `<v>`，
   要么交付前用真 Excel 重算一次（见主文档「公式重算：这条路是死的」）。

3. **交付前必跑门禁**，这是唯一能证明「没丢内容」的手段：

   ```bash
   "$PY" "$SKILLS_ROOT/office-base/content_assert.py" \
         "E:/path/out.xlsx" --baseline "E:/path/in.xlsx"
   ```

## 验证清单（逐条可复现）

```python
# 1) 原始 sheet 字节不变
zipfile.ZipFile(tgt).read("xl/worksheets/sheet1.xml") == \
zipfile.ZipFile(src).read("xl/worksheets/sheet1.xml")

# 2) 媒体文件逐个 md5 一致
# 3) cellimages.xml 与 _rels 字节一致（DISPIMG 机制完好）
# 4) 真 Excel 重算：关键汇总值与源数据独立复算一致
```

> **判断依据**：`content_assert.py --baseline` 的四类计数只增不减 + 上面第 1/2/3 条字节比对，
> 全部通过才算保 part 成功。
> **只看「文件能打开」不算** —— 丢图的文件照样能打开。
