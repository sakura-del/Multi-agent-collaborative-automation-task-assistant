"""草稿智能预审 API 契约测试（Issue #87 主线 A）。"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from app.api.deps import get_current_user_or_api_key
from app.api.v1.endpoints import manuscript_review
from app.core.exceptions import UnauthorizedException

_SAMPLE = """# 草稿标题

## 1 引言

本文研究关系抽取 [1]。

## 参考文献

[1] 张三. 关系抽取综述. 2023.
"""


def _make_client(*, authenticated: bool = True) -> TestClient:
    app = FastAPI()
    # 生产应用有全局异常处理器；最小测试应用需要显式注册才能返回 401
    app.add_exception_handler(
        UnauthorizedException,
        lambda _request, exc: JSONResponse(status_code=401, content={"detail": str(exc)}),
    )
    app.include_router(manuscript_review.router)
    if authenticated:
        app.dependency_overrides[get_current_user_or_api_key] = lambda: SimpleNamespace(
            id=uuid.uuid4()
        )
    return TestClient(app)


@pytest.fixture(autouse=True)
def _stub_llm(monkeypatch: pytest.MonkeyPatch) -> None:
    """避免 API 测试触达真实平台模型：返回 None 触发确定性降级路径。"""

    class _Manager:
        def get_primary(self) -> Any | None:
            return None

    monkeypatch.setattr("app.llm.factory.get_llm_manager", lambda: _Manager())


def test_review_requires_authentication() -> None:
    client = _make_client(authenticated=False)
    response = client.post(
        "/manuscript/review",
        files={"file": ("draft.md", _SAMPLE.encode("utf-8"), "text/markdown")},
        data={"verify_references": "false"},
    )
    assert response.status_code == 401


def test_review_returns_structured_report() -> None:
    client = _make_client()
    response = client.post(
        "/manuscript/review",
        files={"file": ("draft.md", _SAMPLE.encode("utf-8"), "text/markdown")},
        data={"verify_references": "false", "focus": "thesis"},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "draft.md"
    assert payload["overall_readiness"] in {"ready", "minor_revision", "major_revision"}
    assert set(payload["counts_by_severity"]) == {"critical", "major", "minor"}
    assert payload["llm_degraded"] is True
    assert isinstance(payload["findings"], list)


def test_review_export_markdown_attachment() -> None:
    client = _make_client()
    response = client.post(
        "/manuscript/review?format=markdown",
        files={"file": ("draft.md", _SAMPLE.encode("utf-8"), "text/markdown")},
        data={"verify_references": "false"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/markdown")
    assert "attachment" in response.headers["content-disposition"]
    assert "草稿预审报告" in response.text


def test_review_rejects_unsupported_file_type() -> None:
    client = _make_client()
    response = client.post(
        "/manuscript/review",
        files={"file": ("draft.exe", b"binary", "application/octet-stream")},
        data={"verify_references": "false"},
    )
    assert response.status_code == 400
    assert "不支持的文件类型" in response.json()["detail"]


def test_review_export_from_report_without_rerun(monkeypatch: pytest.MonkeyPatch) -> None:
    """导出应复用已生成的报告，不再触发第二次预审（解析/审计/LLM）。"""
    client = _make_client()
    review = client.post(
        "/manuscript/review",
        files={"file": ("draft.md", _SAMPLE.encode("utf-8"), "text/markdown")},
        data={"verify_references": "false"},
    )
    assert review.status_code == 200
    report = review.json()

    calls: list[str] = []

    async def _fail_build(**kwargs: Any) -> None:
        calls.append("build")
        raise AssertionError("导出不应重跑预审")

    monkeypatch.setattr(manuscript_review, "build_manuscript_review", _fail_build)

    response = client.post(
        "/manuscript/review/export",
        json={"report": report, "filename": "draft.md"},
    )
    assert calls == []
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/markdown")
    assert "attachment" in response.headers["content-disposition"]
    assert "draft-review.md" in response.headers["content-disposition"]
    assert "草稿预审报告" in response.text


def test_review_export_requires_authentication() -> None:
    client = _make_client(authenticated=False)
    response = client.post(
        "/manuscript/review/export",
        json={"report": {}, "filename": "draft.md"},
    )
    assert response.status_code == 401


def test_review_requires_file_field() -> None:
    client = _make_client()
    response = client.post("/manuscript/review", data={"verify_references": "false"})
    assert response.status_code == 422
