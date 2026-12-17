# 公式重算死路与读回自检：完整说明和示例

> 本文件是 [SKILL.md](../SKILL.md) 的按需参考，不要求默认先读。适用条件：工作簿包含公式、需要写公式列或交付前执行读回自检时必读；入口已列明强制红线与自检判据，换到有 LibreOffice 的环境另查 [legacy-recalc.md](legacy-recalc.md)。入口已保留全部硬规则与默认路径；这里只展开操作细节、示例或历史记录。

上游 `scripts/recalc.py` 通过 `soffice` 驱动 LibreOffice。本机没有 `soffice`，**装不上**，所以缓存值算不出来 —— **不要运行它，也不要找替代 curl 脚本**。

**没有 LibreOffice ≠ 可以写死值。派生列一律写公式，这条红线不因环境降级而放宽。**

- **派生值必须写公式**：单价 `=H4/G4`、毛利率 `=J4/H4`、合计 `=SUM(...)`。
  写死数字等于交付一张不会更新的死表，用户改输入后结果不动，属**不合格产物**。
- 缺的只是**缓存值**（openpyxl 写公式后 `data_only=True` 读回是 `None`）。
  Excel / WPS 打开时会自动重算并显示正确结果，**这不是缺陷**。
- 因此：**不要为了"读回能看到数"而改写死值**，也不要因此判定公式失败。
  读回自检改为校验**公式字符串本身**（见下），而不是校验缓存值。
- 分母可能为 0 时用 `=IFERROR(H4/G4,"")` 或 `=IF(G4=0,"",H4/G4)`，别留 `#DIV/0!`。
- 交付时向用户说明一句：公式单元格需用 Excel/WPS 打开一次才显示计算结果。
- 只有**本来就是常量**的列（原始录入的销量、销售额）才写值。

### 校验替代

上游靠 `recalc.py` 的 JSON 报告检查错误。本机改为**读回自检**。
因为没有缓存值，**自检对象是公式字符串本身，不是读回的数值**：

```python
# openpyxl：默认 data_only=False，读到的就是公式字符串
import openpyxl
wb = openpyxl.load_workbook('output.xlsx')
ws = wb['单价明细']
fs = [(c.coordinate, c.value) for row in ws.iter_rows() for c in row
      if isinstance(c.value, str) and c.value.startswith('=')]
print('公式单元格数:', len(fs))   # 派生列全写死时这里会是 0 —— 那就是不合格
print(fs[:5])
assert ws['I4'].value == '=H4/G4', ws['I4'].value
```

**若派生列的公式数为 0，说明写死了值，产物不合格，必须改成公式重出。**
（本机实测踩过：单价明细整表 0 公式。）

错误码（`#REF!` / `#DIV/0!` / `#VALUE!` / `#NAME?`）本机算不出来，只能靠核对引用范围与分母保护。
交付前把每个公式的引用范围再读一遍。
