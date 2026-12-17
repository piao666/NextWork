# 插图 anchor：oneCellAnchor + 显式 ext 的实现与验收

> 本文件是 [SKILL.md](../SKILL.md) 的按需参考，不要求默认先读。适用条件：工作簿需要插入或保留图片、使用 xlsxwriter insert_image、或验收插图锚点/防变形时必读；入口已给禁止裸 twoCellAnchor 与必跑脚本的硬要求。入口已保留全部硬规则与默认路径；这里只展开操作细节、示例或历史记录。

**插图必须带显式尺寸（`xdr:ext`），禁止裸 twoCellAnchor。** 裸 twoCellAnchor 的宽高由
行列尺寸推导，用户改列宽即拉伸——这是「产物本体渲染门禁」里「插图变形」缺陷的结构性来源。

- **openpyxl 路径天然满足**：`ws.add_image()` 写的就是 oneCellAnchor + ext，无需后处理。
- **xlsxwriter 路径生成后必跑**（`insert_image` 默认写裸 twoCellAnchor）：

```bash
"$PY" "$SKILLS_ROOT/xlsx/scripts/fix_image_anchors.py" --input out.xlsx
# 默认另存 out_anchored.xlsx（不覆盖源）；--output 可指定路径。
# 输出 JSON：converted / already_ok / changed_parts；幂等，重跑 converted=0。
```

- 脚本只处理图片锚点（`xdr:pic`）；图表/形状（`xdr:graphicFrame` / `xdr:sp`）保持原样。
  已有显式 ext 的锚点一律不动（幂等）。转换后交付的是 `_anchored` 件。
- 验收口径：产物 drawings XML 里图片锚点为 oneCellAnchor 且带 `ext cx/cy`；
  改列宽 ±30% 后 ext 不变（2026-12-02 fixture 实测通过，见 `.dev-tmp/f07_anchor_fixture.py`）。
- 本脚本是 zip 级只改 drawings part 的后处理，其余 part 字节不动；对含 WPS 私有图片
  （DISPIMG/cellimages）的包同样安全，但选择文件级路径时「改已有 xlsx（文件级路径）：先探查，再动手」节的探查与
  `content_assert.py --baseline` 门禁不豁免。
