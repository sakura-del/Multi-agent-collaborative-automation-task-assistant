"""可审计溯源包导出 API 测试（Issue #74）。

覆盖方案 §5.2：JSON/Markdown 下载、非法 format 422、waiting_human 允许且 partial、
running 拒绝、跨用户 404、未鉴权 401；并验证检索/筛选聚合与敏感字段不外泄。
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.db.models  # noqa: F401  确保全部 ORM 注册到 Base.metadata
from app.db.base import Base
from app.db.models.screening import ScreeningRecord, SearchLog
from app.db.models.task import Task
from app.db.session import get_db
from app.orchestration.agents.planner import PlannerAgent
from app.orchestration.contracts import TaskStatus
from app.orchestration.events import InMemoryEventPublisher
from app.orchestration.runtime import RuntimeContainer
from app.orchestration.services.task_execution import TaskExecution

REVIEW_REPORT = {
    "final_markdown": "# 综述正文",
    "bibliography": [
        {"index": 1, "title": "Verified Paper", "verification_status": "verified"},
        {
            "index": 2,
            "title": "Retracted Paper",
            "verification_status": "verified",
            "quality_flags": ["retracted"],
        },
    ],
    "stats": {
        "reference_verification": {"total": 2, "verified": 2, "retracted": 1},
    },
    "claim_checks": [
        {
            "claim_id": "n9:c2",
            "sentence_text": "混合检索未产生统计显著增益[E1]。",
            "cited_ref_ids": ["E1"],
            "verdict": "supported",
            "confidence": 0.93,
            "evidence_scope": "full_text",
            "evidence_quote": "Recall@5 p=0.556",
            "locator": {"page_start": 5, "section_title": "结果"},
        }
    ],
    "claim_stats": {"total": 1, "supported": 1, "flagged": 0, "supported_rate": 1.0},
}

MODEL_SNAPSHOT = {
    "provider": "deepseek",
    "model": "deepseek-v4.1-flash",
    "temperature": 0.2,
    "api_key": "sk-secret-123",
    "credential_id": "cred-999",
}


@pytest.fixture
def api_env(tmp_path: Path) -> Iterator[Any]:
    """独立文件型 SQLite 的 TestClient（与 test_reference_download.py 同构）。"""
    from app.main import app

    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'provenance-api.db'}",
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
        review_report: dict[str, Any] | None = REVIEW_REPORT,
        with_screening: bool = False,
    ) -> uuid.UUID:
        await ensure_schema()
        async with session_factory() as session:
            task = Task(
                user_id=user_id,
                title="多智能体文献综述溯源测试",
                description="可审计溯源包导出",
                task_type="literature_review",
                status=status,
                config={"workflow_preset": "literature_review", "api_key": "sk-secret-123"},
                model_snapshot=MODEL_SNAPSHOT,
                review_report=review_report,
                started_at=datetime(2026, 12, 1, 10, 0, tzinfo=UTC),
                completed_at=(
                    datetime(2026, 12, 1, 10, 2, 30, tzinfo=UTC)
                    if status == TaskStatus.COMPLETED.value
                    else None
                ),
                used_tokens=12400,
            )
            session.add(task)
            await session.flush()
            if with_screening:
                log = SearchLog(
                    task_id=task.id,
                    query="multi-agent literature review",
                    sources=["arxiv", "openalex"],
                    hits_total=120,
                    hits_by_source={"arxiv": 80, "openalex": 40},
                    hits_deduped=80,
                )
                session.add(log)
                await session.flush()
                session.add_all(
                    [
                        ScreeningRecord(
                            search_log_id=log.id,
                            task_id=task.id,
                            source="arxiv",
                            source_id=f"seed-{index}",
                            title=f"Screened Paper {index}",
                            authors=["Alice"],
                            current_stage="included" if index < 2 else "title_abstract",
                        )
                        for index in range(5)
                    ]
                )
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


class TestProvenanceDownload:
    def test_json_export(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(
            f"/api/v1/tasks/{task_id}/export/provenance?format=json", headers=headers
        )

        assert response.status_code == 200
        assert "application/json" in response.headers["content-type"]
        assert "attachment" in response.headers.get("content-disposition", "")
        assert ".json" in response.headers.get("content-disposition", "")
        payload = response.json()
        assert payload["schema_version"] == "1.0"
        assert len(payload["content_sha256"]) == 64
        assert payload["task"]["task_id"] == str(task_id)
        assert payload["task"]["workflow_preset"] == "literature_review"
        assert payload["claim_checks"][0]["claim_id"] == "n9:c2"
        assert payload["claim_summary"]["total"] == 1
        # 白名单脱敏：凭据 / 内部推理过程不得出现
        assert "sk-secret-123" not in response.text
        assert "cred-999" not in response.text
        assert "rationale" not in response.text

    def test_markdown_export(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(f"/api/v1/tasks/{task_id}/export/provenance", headers=headers)

        assert response.status_code == 200
        assert "text/markdown" in response.headers["content-type"]
        assert ".md" in response.headers.get("content-disposition", "")
        text = response.content.decode("utf-8")
        assert "可审计溯源报告" in text
        assert "n9:c2" in text
        assert "混合检索未产生统计显著增益" in text
        assert "sk-secret-123" not in text

    def test_aggregates_search_and_screening(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, with_screening=True))

        payload = client.get(
            f"/api/v1/tasks/{task_id}/export/provenance?format=json", headers=headers
        ).json()

        assert len(payload["search_logs"]) == 1
        assert payload["search_logs"][0]["hits_total"] == 120
        assert payload["search_logs"][0]["hits_by_source"]["openalex"] == 40
        assert payload["screening"]["total_records"] == 5
        assert payload["screening"]["by_stage"] == {"included": 2, "title_abstract": 3}
        assert payload["task"]["duration_ms"] == 150_000


class TestProvenancePreconditions:
    def test_invalid_format_returns_422(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        response = client.get(
            f"/api/v1/tasks/{task_id}/export/provenance?format=xml", headers=headers
        )

        assert response.status_code == 422

    def test_waiting_human_export_is_partial(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(
            partial(seed_task, user_id, status=TaskStatus.WAITING_HUMAN.value)
        )

        response = client.get(
            f"/api/v1/tasks/{task_id}/export/provenance?format=json", headers=headers
        )

        assert response.status_code == 200
        assert response.json()["task"]["partial"] is True

    def test_running_task_returns_400(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, status=TaskStatus.RUNNING.value))

        response = client.get(
            f"/api/v1/tasks/{task_id}/export/provenance?format=json", headers=headers
        )

        assert response.status_code == 400
        assert "仅支持" in response.json()["detail"]

    def test_old_task_degrades_to_partial(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, review_report=None))

        response = client.get(
            f"/api/v1/tasks/{task_id}/export/provenance?format=json", headers=headers
        )

        assert response.status_code == 200
        payload = response.json()
        assert payload["task"]["partial"] is True
        assert payload["claim_checks"] == []
        assert payload["reference_audit"]["available"] is False


class TestProvenanceAccessControl:
    def test_requires_authentication(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, _ = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        assert client.get(f"/api/v1/tasks/{task_id}/export/provenance").status_code == 401

    def test_other_user_gets_404(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        owner_id, _ = make_user("alice")
        _other_id, other_headers = make_user("bob")
        task_id = client.portal.call(seed_task, owner_id)

        response = client.get(f"/api/v1/tasks/{task_id}/export/provenance", headers=other_headers)

        assert response.status_code == 404

    def test_unknown_task_gets_404(self, api_env: Any) -> None:
        client, _seed_task, make_user = api_env
        _user_id, headers = make_user("alice")

        response = client.get(f"/api/v1/tasks/{uuid.uuid4()}/export/provenance", headers=headers)

        assert response.status_code == 404


def test_json_is_valid_utf8_without_ascii_escapes() -> None:
    """回归：中文不得被 \\uXXXX 转义（追溯包需可读）。"""
    from app.tools.literature.provenance_exporter import (
        build_provenance_bundle,
        render_provenance_json,
    )

    bundle = build_provenance_bundle(
        task_id="t-1", title="中文主题", status="completed", review_report=REVIEW_REPORT
    )
    payload = render_provenance_json(bundle)
    assert "中文主题" in payload
    assert json.loads(payload)["task"]["title"] == "中文主题"
