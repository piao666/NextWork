# office-base 依赖、环境预检与文档-实现自检

> **何时必读**：仅在需要核对 Python/lxml/defusedxml 依赖与 vendor 引导、`smoke.py`/`gate_probe.py` 的完整用法与六态分档、或 `preflight.py` 三来源/判定细节时读本文件。入口 `$SKILLS_ROOT/office-base/SKILL.md` 已给出硬规则与预检入口，**不要默认先读全文**。脚本参数手册见 `$SKILLS_ROOT/office-base/references/scripts-reference.md`；完整交付保真断言表见 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`。

## 依赖

- Python 3.11（随包 `resources/python-win` 实测 3.11.9；文档早前写 3.12 是笔误）
- `lxml`（必需，XSD 与树操作都靠它）
- defusedxml —— **已随包 vendored 在 `vendor/`**，无需 pip 安装。
  `validate.py` 会在 import 前把 `vendor/` 插入 `sys.path`。

若自行调用 `validators/` 或 `helpers/` 子模块，需同样确保 `vendor/` 在
`sys.path` 中，否则 import defusedxml 会去找系统包。

### smoke.py / gate_probe.py — 文档-实现一致性自检（改文档后必跑）


**这两个脚本不是交付门禁，是「改完 SKILL.md 之后的自检」。** 它们验的对象是文档本身。

| 脚本 | 验什么 | 何时跑 | 不需要样本 |
|---|---|---|---|
| `scripts/smoke.py` | 每个脚本按它该有的方式能否加载（`--help` / 空跑），按失败首因分档 | 改完任一 SKILL.md 后 | ✅ |
| `scripts/gate_probe.py` | 门禁脚本按**文档里写的参数形态**能否跑出结论 | 改了门禁调用示例后 | ❌ 需样本产物 |

```bash
PY="$SKILLS_ROOT/../resources/python-win/python.exe"   # 必须随包 Python，系统 Python 缺包会假失败

# 1) 加载性自检（26 个脚本，约 10 秒）
"$PY" "$SKILLS_ROOT/office-base/scripts/smoke.py"
"$PY" "$SKILLS_ROOT/office-base/scripts/smoke.py" --only pptx,xlsx
"$PY" "$SKILLS_ROOT/office-base/scripts/smoke.py" --update   # 确认新状态无误后写基线

# 2) 文档参数实跑（需一份合格产物）
"$PY" "$SKILLS_ROOT/office-base/scripts/gate_probe.py" \
    --docx out.docx --xlsx out.xlsx --pptx deck.pptx --pdf out.pdf --outdir .
```

**`smoke.py` 的六个状态，只有前两个是「正常」**：

| 状态 | 含义 | 该怎么办 |
|---|---|---|
| `OK` | 能加载 | 无 |
| `NEEDS_BOOTSTRAP` | 缺 `sys.path` 引导（同目录有该模块，只是没进路径） | 文档必须写「引导写法」调它，不能裸跑 |
| `NO_HELP` | 脚本没有 `--help`（裸 `sys.argv` 风格） | 正常，探针会自动改用空跑 |
| `MISSING_DEP` | 缺第三方包，且本机装不上 | 文档必须标注「本机不可用 + 替代路径」 |
| `ENV_LIMIT` | 宿主权限拒绝（临时目录删不掉等） | 环境问题，非脚本缺陷；真机复验 |
| `OTHER` | 待查异常 | **优先看这个** |

**`gate_probe.py` 的价值在反向测试**：它曾抓住 `assert_sheet_layout.py --json` 的
接口不一致 —— 同一族里 `assert_layout.py --json` 是开关、`assert_sheet_layout.py --json`
要 FILE，文档按开关写，照抄报 `rc=2 expected one argument`。
把 bug 故意注回去，工具能复现抓出；恢复后 14/14 通过。

> **为什么不能进 CI**：这两条都要 Windows + 随包 Python + 真产物样本；
> CI 跑在 ubuntu 上且没有这些 Office 依赖。**它们是本地开发期工具**，
> 不是流水线门禁。CI 里的 `build-skills` 只验打包，不验可执行性。


### Python 解释器：唯一权威是 `preflight.py` 的输出


盘上常有 **2 份以上** Python 运行时，内容不同、可写范围也不同：

| 来源 | 路径写法 | 特点 |
|---|---|---|
| 客户端用户级（**优先**） | `%APPDATA%/*/runtimes/python-win/python.exe` | 可写任意用户目录；模块少（多数只有 `lxml` + `python-docx`） |
| 随包（安装目录） | `<安装目录>/resources/python-win/python.exe` | 模块全（`openpyxl` / `python-pptx` / `Pillow` / `pypdf`）；**只能写仓库内目录**，写到用户工作目录会 `PermissionError` |
| 环境变量注入 | `$PYTHON` / `$LOBSTERAI_PYTHON_ROOT` | 引擎注入时的权威值 |

**判定规则（不要靠猜，也不要写死产品名）**：

1. **先跑预检**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json`。
   它用 `%APPDATA%/*/runtimes/...` 通配 + 安装盘符扫描发现全部候选，**不需要你猜产品名**。
2. **看 `recommended_python_for.<模块名>`**：任一解释器带该模块即可用，用它给的
   `python` 路径调用。**只有所有解释器都缺该模块**才走替代路径（如降级 SheetJS）。
3. **写路径时用通配**：文档里写 `%APPDATA%/*/runtimes/python-win/python.exe`，
   不写 `%APPDATA%/NextWork/...` 或 `%APPDATA%/NextWorkTest/...`——产品名随构建变体变化。
4. 已有 `$PYTHON` 环境变量时直接用它，它才是引擎实际选定的那个。

**绝对不要**：裸 `python`（PATH 上可能是别的版本、缺 `lxml`）；现场 `pip install` / `npm install`。
