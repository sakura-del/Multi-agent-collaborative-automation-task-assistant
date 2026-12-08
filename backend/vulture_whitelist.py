"""Vulture 死代码扫描白名单（官方属性引用写法，配合 `--min-confidence 90`）。

仅收录框架协议/异步上下文管理器或有意保留的接口签名参数。
"""

# mypy: ignore-errors
# ruff: noqa

# Async context manager protocol args (app/tools/literature/zotero_client.py)
_.exc_type  # noqa: F821
_.traceback  # noqa: F821

# Keyword-only interface parameter kept for caller compatibility (task_refresh._summarize)
_.has_errors  # noqa: F821
