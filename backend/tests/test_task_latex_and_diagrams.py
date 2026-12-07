"""LaTeX 工程包与综述配图接口（Issue #106 Phase 1/2）契约测试。

    GET /api/v1/tasks/{task_id}/export/latex?template=...&include_provenance_appendix=...
    GET /api/v1/tasks/{task_id}/diagrams

要求：
- owner-scoped：跨用户/不存在一律 404；
- 仅 ``completed`` 任务可导出/出图，其余 400 且说明原因；
- LaTeX 返回 ``application/zip`` + RFC 5987 ``Content-Disposition``，zip 内含 main.tex/references.bib；
- 非法 ``template`` 由 FastAPI 校验为 422；
- 配图接口返回固定三张图（timeline / evidence_heatmap / taxonomy_mermaid）。
"""

from __future__ import annotations

import asyncio
import io
import uuid
import zipfile
from collections.abc import Iterator
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.db.models  # noqa: F401  确保全部 ORM 注册到 Base.metadata
from app.db.base import Base
from app.db.models.task import Task
from app.db.session import get_db
from app.orchestration.agents.planner import PlannerAgent
from app.orchestration.contracts import TaskStatus
from app.orchestration.events import InMemoryEventPublisher
from app.orchestration.runtime import RuntimeContainer
from app.orchestration.services.task_execution import TaskExecution

BIBLIOGRAPHY = [
    {
        "index": 1,
        "title": "Ragas: Automated Evaluation of Retrieval Augmented Generation",
        "source_url": "https://arxiv.org/abs/2309.15217v2",
        "authors": ["Shahul Es", "Jithin James"],
        "year": 2023,
        "language": "en-US",
    },
    {
        "index": 2,
        "title": "面向学位论文的中文参考文献著录规则研究",
        "source_url": "https://doi.org/10.1234/zh.journal.2024.001",
        "authors": ["牛耕田", "李泽"],
        "year": 2024,
        "language": "zh-CN",
    },
]

FINAL_MARKDOWN = (
    "## 引言\n\n检索增强生成[1]与多智能体协作[2]是两条主线。\n\n" "## 方法\n\n本文采用四角色协作。"
)

EVIDENCE_MATRIX = {
    "questions": ["引用可靠性"],
    "cells": [
        {
            "question_index": 0,
            "bucket": "strong",
            "claim_ids": ["c1"],
            "ref_indices": [0],
            "evidence_kind": "full_text",
            "summary": "证据充分",
            "suggested_query": "",
        }
    ],
}


def _review_report(
    *,
    final_markdown: str | None = FINAL_MARKDOWN,
    bibliography: list[dict[str, Any]] | None = BIBLIOGRAPHY,
) -> dict[str, Any] | None:
    if final_markdown is None:
        return None
    return {
        "final_markdown": final_markdown,
        "bibliography": bibliography or [],
        "evidence_matrix": EVIDENCE_MATRIX,
        "stats": {
            "reference_verification": {
                "verified": 2,
                "metadata_mismatch": 0,
                "not_found": 0,
                "unverified": 0,
            }
        },
        "claim_stats": {"total": 2, "supported": 2},
    }


@pytest.fixture
def api_env(tmp_path: Path) -> Iterator[Any]:
    """独立文件型 SQLite 的 TestClient（与 test_reference_download.py 同构）。"""
    from app.main import app

    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'latex-diagrams-api.db'}",
        connect_args={"timeout": 10},
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    state = {"created": False}

    async def ensure_schema() -> None:
        if state["created"]:
            return
        async with engine.begin() as connection:
            await connection.exec_driver_sql("PRAGMA journal_mode=WAL")
            await connection.run_sync(Base.metadata.create_all)
        state["created"] = True

    async def override_get_db():
        await ensure_schema()
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    client.__enter__()

    container = RuntimeContainer(
        session_factory=session_factory,
        planner_factory=lambda: PlannerAgent(),
        agent_factory=lambda agent_type: None,
        event_publisher=InMemoryEventPublisher(),
    )
    app.state.container = container
    app.state.runtime = TaskExecution(container)

    async def seed_task(
        user_id: uuid.UUID,
        *,
        status: str = TaskStatus.COMPLETED.value,
        review_report: dict[str, Any] | None = None,
    ) -> uuid.UUID:
        """直接写一条已带 review_report 的任务（不跑执行链路）。"""
        await ensure_schema()
        async with session_factory() as session:
            task = Task(
                user_id=user_id,
                title="LaTeX 工程包测试任务",
                description="导出接口契约",
                task_type="literature_review",
                status=status,
                config={"workflow_preset": "literature_review"},
                review_report=review_report if review_report is not None else _review_report(),
            )
            session.add(task)
            await session.commit()
            return task.id

    def make_user(username: str) -> tuple[uuid.UUID, dict[str, str]]:
        from app.core.security import create_access_token
        from app.db.models.user import User

        async def _create() -> uuid.UUID:
            await ensure_schema()
            async with session_factory() as session:
                user = User(
                    username=username,
                    email=f"{username}@example.com",
                    password_hash="x",
                    role="user",
                    is_active=True,
                )
                session.add(user)
                await session.commit()
                return user.id

        user_id = client.portal.call(_create)
        token = create_access_token(str(user_id))
        return user_id, {"Authorization": f"Bearer {token}"}

    yield client, seed_task, make_user

    try:
        client.portal.call(container.close)
    except Exception:
        pass
    client.__exit__(None, None, None)
    app.dependency_overrides.clear()
    asyncio.run(engine.dispose())


class TestLatexExport:
    def test_returns_zip_with_tex_and_bib(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(f"/api/v1/tasks/{task_id}/export/latex", headers=headers)

        assert response.status_code == 200
        assert response.headers["content-type"].startswith("application/zip")
        disposition = response.headers.get("content-disposition", "")
        assert "attachment" in disposition
        assert ".zip" in disposition

        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            names = set(archive.namelist())
            assert {"main.tex", "references.bib", "README.txt"} <= names
            main_tex = archive.read("main.tex").decode("utf-8")
            assert r"\documentclass" in main_tex
            assert r"\cite{" in main_tex
            assert r"\begin{document}" in main_tex

    def test_ieee_template_switches_documentclass(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(
            f"/api/v1/tasks/{task_id}/export/latex",
            params={"template": "ieee"},
            headers=headers,
        )

        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            assert "IEEEtran" in archive.read("main.tex").decode("utf-8")

    def test_provenance_appendix_is_opt_in(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(
            f"/api/v1/tasks/{task_id}/export/latex",
            params={"include_provenance_appendix": "true"},
            headers=headers,
        )

        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            assert "可审计溯源摘要" in archive.read("main.tex").decode("utf-8")

    def test_invalid_template_is_422(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(
            f"/api/v1/tasks/{task_id}/export/latex",
            params={"template": "plain"},
            headers=headers,
        )

        assert response.status_code == 422

    def test_running_task_is_400(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, status=TaskStatus.RUNNING.value))

        response = client.get(f"/api/v1/tasks/{task_id}/export/latex", headers=headers)

        assert response.status_code == 400
        assert "已完成" in response.json()["detail"]

    def test_task_without_markdown_is_400(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, review_report={}))

        response = client.get(f"/api/v1/tasks/{task_id}/export/latex", headers=headers)

        assert response.status_code == 400
        assert "综述" in response.json()["detail"]

    def test_cross_user_is_404(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        owner_id, _ = make_user("alice")
        _, other_headers = make_user("bob")
        task_id = client.portal.call(seed_task, owner_id)

        response = client.get(f"/api/v1/tasks/{task_id}/export/latex", headers=other_headers)

        assert response.status_code == 404

    def test_unauthenticated_is_401(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, _ = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(f"/api/v1/tasks/{task_id}/export/latex")

        assert response.status_code == 401


class TestSurveyDiagrams:
    def test_returns_three_diagrams(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(f"/api/v1/tasks/{task_id}/diagrams", headers=headers)

        assert response.status_code == 200
        payload = response.json()
        assert payload["task_id"] == str(task_id)
        assert [item["kind"] for item in payload["diagrams"]] == [
            "timeline",
            "evidence_heatmap",
            "taxonomy_mermaid",
        ]
        taxonomy = payload["diagrams"][2]
        assert taxonomy["mermaid_code"].startswith("flowchart LR")
        assert taxonomy["source_ref_ids"]

    def test_timeline_and_heatmap_present(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        payload = client.get(f"/api/v1/tasks/{task_id}/diagrams", headers=headers).json()

        timeline = payload["diagrams"][0]["chart_data"]
        heatmap = payload["diagrams"][1]["chart_data"]
        assert timeline["available"] is True
        assert timeline["total"] == 2
        assert heatmap["available"] is True
        assert len(heatmap["cells"]) == 4

    def test_running_task_is_400(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, status=TaskStatus.RUNNING.value))

        response = client.get(f"/api/v1/tasks/{task_id}/diagrams", headers=headers)

        assert response.status_code == 400
        assert "已完成" in response.json()["detail"]

    def test_cross_user_is_404(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        owner_id, _ = make_user("alice")
        _, other_headers = make_user("bob")
        task_id = client.portal.call(seed_task, owner_id)

        response = client.get(f"/api/v1/tasks/{task_id}/diagrams", headers=other_headers)

        assert response.status_code == 404
