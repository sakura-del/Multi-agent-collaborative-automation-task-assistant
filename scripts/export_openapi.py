#!/usr/bin/env python3
"""导出 FastAPI OpenAPI 3.1 Schema，用于前后端契约漂移检测。

用法：
    # 生成 / 更新契约快照
    python scripts/export_openapi.py --output docs/api/openapi.json

    # CI 漂移检查（不写文件，若与已提交快照不一致则 exit 1）
    python scripts/export_openapi.py --output docs/api/openapi.json --check
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"


def _ensure_safe_test_env() -> None:
    """保证离线导入 FastAPI app 时不依赖真实数据库或密钥。"""
    os.environ.setdefault("APP_ENV", "test")
    os.environ.setdefault("DATABASE__URL", "sqlite+aiosqlite:///:memory:")
    os.environ.setdefault("REDIS__URL", "redis://localhost:6379/0")
    os.environ.setdefault("JWT_SECRET_KEY", "openapi-export-placeholder-key")
    os.environ.setdefault("RAG_EMBEDDING_MOCK", "1")
    os.environ.setdefault("RAG_RERANKER_MOCK", "1")


def export_schema() -> str:
    _ensure_safe_test_env()
    if str(BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(BACKEND_DIR))

    from app.main import app

    schema = app.openapi()
    return json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export or verify FastAPI OpenAPI schema")
    parser.add_argument(
        "--output",
        type=Path,
        default=REPO_ROOT / "docs" / "api" / "openapi.json",
        help="OpenAPI JSON 输出路径",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="仅比对现有快照，不一致则返回非零退出码",
    )
    args = parser.parse_args(argv)

    rendered = export_schema()
    if args.check:
        if not args.output.exists():
            print(f"[openapi-drift] 缺少快照文件: {args.output}", file=sys.stderr)
            return 1
        current = args.output.read_text(encoding="utf-8")
        if current != rendered:
            print(
                f"[openapi-drift] OpenAPI Schema 已漂移，请运行 "
                f"`python scripts/export_openapi.py --output {args.output}` 更新快照并同步前端类型。",
                file=sys.stderr,
            )
            return 1
        print(f"[openapi-drift] OK ({args.output})")
        return 0

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(rendered, encoding="utf-8")
    print(f"[openapi-export] 已写入 {args.output} ({len(rendered)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
