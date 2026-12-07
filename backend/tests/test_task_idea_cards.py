"""选题构思卡片接口（Issue #85）契约测试。

    GET  /api/v1/tasks/{task_id}/idea-cards
    POST /api/v1/tasks/{task_id}/idea-cards?regenerate=...

要求：
- owner-scoped：跨用户 / 不存在一律 404；
- 仅 ``completed`` 可查看/生成，其余 400；
- 未生成时 GET 返回空列表，POST 生成后写入 ``review_report["idea_cards"]`` 并返回；
- ``regenerate=false`` 命中缓存不调用模型，``regenerate=true`` 重算；
- LLM 输出非法或失败时返回 400「生成失败」，不留半成品。
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Iterator
from functools import partial
from pathlib import Path
from types import SimpleNamespace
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
    {"index": 1, "title": "Ragas: Automated Evaluation of RAG", "year": 2023},
    {"index": 2, "title": "RAGTruth: Hallucination Corpus", "year": 2023},
]

EVIDENCE_MATRIX = {
    "questions": ["论断核验"],
    "cells": [
        {
            "question_index": 0,
            "bucket": "gap",
            "claim_ids": [],
            "ref_indices": [],
            "evidence_kind": "none",
            "summary": "缺少论断级证据链",
            "suggested_query": "claim verification RAG",
        }
    ],
}

EXTRACT_INSIGHTS = [
    {
        "ref_index": 1,
        "effective_mechanism": "证据对齐闸门",
        "failure_condition": "长文跨章",
        "open_problem": "跨语言证据映射",
    }
]


def _valid_output(count: int = 3) -> str:
    cards = [
        {
            "card_id": f"idea-{index + 1}",
            "title": f"选题 {index + 1}",
            "problem": "现有系统缺少论断级核验。",
            "insight": "瓶颈在证据链。",
            "proposed_mechanism": "生成前插入对齐闸门。",
            "validation_plan": "120-run 消融验证错误引用率。",
            "cited_ref_ids": ["E1", "E2"] if index == 0 else ["E2"],
            "locators": [{"page_start": 2 + index}],
            "novelty_rationale": "首次前置核验。",
        }
        for index in range(count)
    ]
    return json.dumps({"cards": cards}, ensure_ascii=False)


class FakeLLM:
    def __init__(self, outputs: list[str]) -> None:
        self.outputs = list(outputs)
        self.calls = 0

    async def chat(self, messages: list[Any], **kwargs: Any) -> SimpleNamespace:
        self.calls += 1
        index = min(self.calls - 1, len(self.outputs) - 1)
        return SimpleNamespace(content=self.outputs[index])


def _review_report(*, bibliography: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "final_markdown": "## 引言\n\n正文。",
        "bibliography": BIBLIOGRAPHY if bibliography is None else bibliography,
        "evidence_matrix": EVIDENCE_MATRIX,
        "stats": {"extract_insights": EXTRACT_INSIGHTS},
        "claim_checks": [],
        "claim_stats": {"total": 0, "supported": 0},
    }


@pytest.fixture
def api_env(tmp_path: Path) -> Iterator[Any]:
    """独立文件型 SQLite 的 TestClient（与 test_task_latex_and_diagrams.py 同构）。"""
    from app.main import app

    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'idea-cards-api.db'}",
        connect_args={"timeout": 10},
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    state = {"created": False}

    async def ensure_schema() -> None:
        if state["created"]:
            return
        async with engine.begin() as connection:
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
        await ensure_schema()
        async with session_factory() as session:
            task = Task(
                user_id=user_id,
                title="选题构思卡片测试任务",
                description="Idea Card API",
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

    yield client, seed_task, make_user, app

    try:
        client.portal.call(container.close)
    except Exception:
        pass
    client.__exit__(None, None, None)
    app.dependency_overrides.clear()
    asyncio.run(engine.dispose())


def _patch_llm(monkeypatch: pytest.MonkeyPatch, app: Any, llm: FakeLLM) -> None:
    monkeypatch.setattr(app.state.runtime, "_platform_llm", lambda: llm, raising=True)


class TestIdeaCardsApi:
    def test_get_returns_empty_before_generation(self, api_env: Any) -> None:
        client, seed_task, make_user, _app = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(f"/api/v1/tasks/{task_id}/idea-cards", headers=headers)

        assert response.status_code == 200
        body = response.json()
        assert body["task_id"] == str(task_id)
        assert body["cards"] == []
        assert body["generated_at"]

    def test_post_generates_and_caches(self, api_env: Any, monkeypatch: pytest.MonkeyPatch) -> None:
        client, seed_task, make_user, app = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)
        llm = FakeLLM([_valid_output(3)])
        _patch_llm(monkeypatch, app, llm)

        response = client.post(f"/api/v1/tasks/{task_id}/idea-cards", headers=headers)

        assert response.status_code == 200
        cards = response.json()["cards"]
        assert len(cards) == 3
        assert cards[0]["cited_ref_ids"] == ["E1", "E2"]
        assert llm.calls == 1

        # 缓存命中：GET 直接返回，且 regenerate=false 的 POST 不再调用模型
        cached = client.get(f"/api/v1/tasks/{task_id}/idea-cards", headers=headers)
        assert cached.status_code == 200
        assert len(cached.json()["cards"]) == 3
        second = client.post(
            f"/api/v1/tasks/{task_id}/idea-cards",
            params={"regenerate": "false"},
            headers=headers,
        )
        assert second.status_code == 200
        assert llm.calls == 1

    def test_regenerate_replaces_cached_cards(
        self, api_env: Any, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        client, seed_task, make_user, app = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)
        _patch_llm(monkeypatch, app, FakeLLM([_valid_output(3)]))
        assert client.post(f"/api/v1/tasks/{task_id}/idea-cards", headers=headers).json()["cards"]
        _patch_llm(monkeypatch, app, FakeLLM([_valid_output(1)]))

        response = client.post(
            f"/api/v1/tasks/{task_id}/idea-cards",
            params={"regenerate": "true"},
            headers=headers,
        )

        assert response.status_code == 200
        assert len(response.json()["cards"]) == 1

    def test_cross_user_is_404(self, api_env: Any) -> None:
        client, seed_task, make_user, _app = api_env
        owner_id, _owner_headers = make_user("alice")
        _other_id, other_headers = make_user("bob")
        task_id = client.portal.call(seed_task, owner_id)

        response = client.get(f"/api/v1/tasks/{task_id}/idea-cards", headers=other_headers)

        assert response.status_code == 404

    def test_non_completed_task_is_400(self, api_env: Any) -> None:
        client, seed_task, make_user, _app = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(
            partial(seed_task, user_id, status=TaskStatus.RUNNING.value)
        )

        response = client.get(f"/api/v1/tasks/{task_id}/idea-cards", headers=headers)

        assert response.status_code == 400
        assert "已完成" in response.json()["detail"]

    def test_unauthenticated_is_401(self, api_env: Any) -> None:
        client, seed_task, make_user, _app = api_env
        user_id, _headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(f"/api/v1/tasks/{task_id}/idea-cards")

        assert response.status_code == 401

    def test_generation_failure_is_400(self, api_env: Any, monkeypatch: pytest.MonkeyPatch) -> None:
        client, seed_task, make_user, app = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)
        _patch_llm(monkeypatch, app, FakeLLM(["不是 JSON", "仍然不是 JSON"]))

        response = client.post(f"/api/v1/tasks/{task_id}/idea-cards", headers=headers)

        assert response.status_code == 400
        assert "生成失败" in response.json()["detail"]

    def test_no_bibliography_is_400(self, api_env: Any, monkeypatch: pytest.MonkeyPatch) -> None:
        client, seed_task, make_user, app = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(
            partial(seed_task, user_id, review_report=_review_report(bibliography=[]))
        )
        _patch_llm(monkeypatch, app, FakeLLM([_valid_output(1)]))

        response = client.post(f"/api/v1/tasks/{task_id}/idea-cards", headers=headers)

        assert response.status_code == 400
        assert "参考文献" in response.json()["detail"]
