#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""signature_loader.py —— 加载 signatures/*.json，并把 `extends` 继承链合并成一份完整签名。

为什么需要这一步
----------------
contract / bid 都声明了 `"extends": "general-doc"`，但在本脚本出现之前，全仓
**没有任何代码做继承合并**：子签名只能把 page/margins 这类关键字段整段抄一遍，
抄漏了就静默回退到默认值（apply-signature.py 的 1440/1797 兜底）。
本脚本把「父 → 子」的深合并做成唯一入口，让签名真正可被代码消费。

合并语义
--------
- 对象（dict）：递归合并，两边键取并集
- 数组（list）：**整体替换**，不拼接（半套标书目录 + 半套通用清单是灾难）
- `null`：**显式清空**，表示这里就是没有值，不要从父签名继承
  例：子签名写 `"toc": null` 表示「本签名不要目录」，父签名的 toc 不得继承过来
- 其余标量：子覆盖父

用法
----
    from signature_loader import load, resolve

    sig = load("bid")                 # 已合并 general-doc 的全部字段
    sig = resolve("gongwen", {"margins": {"topMm": 40}})   # 临时补丁

纯标准库，不依赖 lxml / python-docx，可被 apply-signature.py、门禁脚本、单测共用。
"""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

# SKILLs/office-routing/signatures/（本文件在 scripts/ 下）
SIGNATURE_DIR = Path(__file__).resolve().parent.parent / "signatures"


class SignatureError(Exception):
    """签名加载失败的基类。"""


class SignatureNotFoundError(SignatureError):
    """signatures/<id>.json 不存在。"""


class SignatureCycleError(SignatureError):
    """extends 继承链成环。"""


class SignatureFormatError(SignatureError):
    """JSON 语法错误或 extends 不是字符串。"""


def deep_merge(base: Any, patch: Any) -> Any:
    """把 patch 深合并到 base 上，返回新对象（不修改入参）。

    规则见模块文档：对象递归、数组替换、null 清空、标量覆盖。
    """
    if isinstance(base, dict) and isinstance(patch, dict):
        merged: Dict[str, Any] = {k: deepcopy(v) for k, v in base.items()}
        for key, value in patch.items():
            if value is None:
                # 显式清空：不继承父值
                merged[key] = None
            elif isinstance(merged.get(key), dict) and isinstance(value, dict):
                merged[key] = deep_merge(merged[key], value)
            else:
                merged[key] = deepcopy(value)
        return merged
    return deepcopy(patch)


def _read_raw(sig_id: str, signature_dir: Optional[Path] = None) -> Dict[str, Any]:
    directory = Path(signature_dir) if signature_dir is not None else SIGNATURE_DIR
    path = directory / f"{sig_id}.json"
    if not path.is_file():
        raise SignatureNotFoundError(f"找不到 signature：{path}")
    try:
        with path.open(encoding="utf-8") as fh:
            data = json.load(fh)
    except json.JSONDecodeError as exc:
        raise SignatureFormatError(f"{path} 不是合法 JSON：{exc}") from exc
    if not isinstance(data, dict):
        raise SignatureFormatError(f"{path} 顶层必须是 JSON 对象")
    return data


def load(sig_id: str, *, signature_dir: Optional[Path] = None) -> Dict[str, Any]:
    """加载 sig_id 并把 extends 继承链递归深合并，返回完整签名（不含缓存副作用）。"""
    return _load_chain(sig_id, signature_dir, seen=())


def _load_chain(
    sig_id: str,
    signature_dir: Optional[Path],
    seen: Tuple[str, ...],
) -> Dict[str, Any]:
    if sig_id in seen:
        chain = " -> ".join((*seen, sig_id))
        raise SignatureCycleError(f"extends 继承成环：{chain}")

    data = _read_raw(sig_id, signature_dir)
    parent_id = data.get("extends")
    if parent_id is None or parent_id == "":
        return data
    if not isinstance(parent_id, str):
        raise SignatureFormatError(f"{sig_id}.json 的 extends 必须是字符串或 null")

    parent = _load_chain(parent_id, signature_dir, seen=(*seen, sig_id))
    merged = deep_merge(parent, data)
    # 子签名的 id 必须是自己（万一子文件漏写 id，也不要被父的覆盖成父 id）
    merged["id"] = sig_id
    return merged


def resolve(
    sig_id: str,
    override: Optional[Dict[str, Any]] = None,
    *,
    signature_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """加载并合并继承链后，再把 override 补丁深合并上去（临时覆盖用）。"""
    merged = load(sig_id, signature_dir=signature_dir)
    if override:
        merged = deep_merge(merged, override)
        merged["id"] = sig_id
    return merged


def list_signatures(*, signature_dir: Optional[Path] = None) -> list[str]:
    """返回目录下所有签名 id（按文件名排序，便于自查脚本遍历）。"""
    directory = Path(signature_dir) if signature_dir is not None else SIGNATURE_DIR
    return sorted(p.stem for p in directory.glob("*.json"))


if __name__ == "__main__":  # 手动查看合并结果：python signature_loader.py bid
    import sys

    target = sys.argv[1] if len(sys.argv) > 1 else "general-doc"
    print(json.dumps(resolve(target), ensure_ascii=False, indent=2))
