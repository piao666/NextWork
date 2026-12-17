# 数据清洗前的类型审计（完整步骤与代码）

> 本文件是 [SKILL.md](../SKILL.md) 的按需参考，不要求默认先读。适用条件：在任何清洗、筛选或排除行的操作之前必读；入口已保留审计报告硬要求。入口已保留全部硬规则与默认路径；这里只展开操作细节、示例或历史记录。

清洗 / 筛选 / 排除行之前，先看清每列到底是什么类型，并把分布写进回复：

```python
import openpyxl, collections
wb = openpyxl.load_workbook('in.xlsx', data_only=True)
ws = wb[wb.sheetnames[0]]
rows = list(ws.iter_rows(values_only=True))
header, body = rows[0], rows[1:]
for j, name in enumerate(header):
    c = collections.Counter(type(r[j]).__name__ for r in body)
    print(f'{name}: {dict(c)}')      # 例：{'float': 888, 'int': 23, 'str': 4}
# 定位异常：空串 / None / 数字列里混入的 str / 表尾垃圾行
bad = [(i + 2, r) for i, r in enumerate(body)
       if any(v is None or (isinstance(v, str) and not v.strip()) for v in r[:len(header)])]
print('空值行:', bad[:10], '共', len(bad))
```

pandas 侧等价（`pandas` 未预装 —— 先用 `find_spec('pandas')` 探测，
确认存在再跑；缺时用上面的 openpyxl 版本，不要现场 pip install。判据见入口「本客户端环境约束（nextclaw 注入）与 Office COM 红线」及 preflight 实测）：

```python
import pandas as pd
df = pd.read_excel('in.xlsx')
print(df.dtypes.to_string(), df.notna().sum().to_string(), sep='\n\n')
print(df.map(type).apply(lambda s: s.value_counts()).to_string())  # 逐列 dtype 明细
```

报告要求：

- 写出每列分布（`888 float / 23 int / 4 str` 这种形式），不要只写总行数。
- 显式点名异常：空串、`None`、混合类型列、表尾垃圾行（合计行/备注行被当成数据）。
- **排除规则写进回复**（或落在产物单元格备注里）：按什么条件排除、排除了多少行、为什么。
- 不许「静默排除碰巧一致」—— 结果对上了不代表清洗过程正确。
  与「Requirements for every output」中「清洗 / 筛选 / 排除行必须可审计」一条呼应。
