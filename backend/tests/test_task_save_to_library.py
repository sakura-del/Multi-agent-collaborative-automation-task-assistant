"""任务参考文献一键沉淀入「我的引用库」（Issue #99）。

端点：``POST /api/v1/tasks/{task_id}/save-to-library``

复用既有 ``ReferenceLibraryService.save()`` 的四态回执（created/skipped/merged/rejected）
与 ``csl_item_from_bibliography_entry()`` 的 CSL 转换，保证与 BibTeX/RIS/LaTeX 导出 100% 同源。

契约：

- 201：正常入库（含部分成功）；重复调用幂等（``created=0, skipped=N``）；
- 400：任务无 ``review_report`` / bibliography 为空 / 全部条目被拒或被撤稿过滤；
- 404：任务不存在或不属于当前用户（不泄漏存在性）；
- 401：未认证。
"""

from __future__ import annotations

import asyncio
import uuid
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

#: 两条完整可入库的参考文献（含 year + doi/source_url）。
BIBLIOGRAPHY = [
    {
        "index": 1,
        "title": "Ragas: Automated Evaluation of Retrieval Augmented Generation",
        "source_url": "https://arxiv.org/abs/2309.15217v2",
        "authors": ["Shahul Es", "Jithin James"],
        "year": 2023,
        "language": "en-US",
        "doi": "10.18653/v1/2024.eacl-demo.16",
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

#: 缺年份 + 无 DOI/URL（准入拒绝）。
ENTRY_MISSING_YEAR = {
    "index": 2,
    "title": "缺年份的不可入库条目",
    "authors": ["某作者"],
}

#: 已撤稿条目（Issue #31 的质量标记）。
RETRACTED_ENTRY = {
    "index": 3,
    "title": "Retracted Study on Retrieval Augmentation",
    "source_url": "https://arxiv.org/abs/2401.00001",
    "authors": ["Retracted Author"],
    "year": 2024,
    "is_retracted": True,
    "quality_flags": ["retracted"],
}


@pytest.fixture
def api_env(tmp_path: Path) -> Iterator[Any]:
    """独立文件型 SQLite 的 TestClient（与 test_reference_download.py 同构）。"""
    from app.main import app

    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'save-to-library.db'}",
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
        bibliography: list[dict[str, Any]] | None = BIBLIOGRAPHY,
        with_report: bool = True,
    ) -> uuid.UUID:
        """直接写一条已带 review_report 的任务（不跑执行链路）。"""
        await ensure_schema()
        async with session_factory() as session:
            review_report: dict[str, Any] | None
            if not with_report:
                review_report = None
            else:
                review_report = {"bibliography": bibliography}
            task = Task(
                user_id=user_id,
                title="引用库沉淀测试",
                description="Issue #99 契约",
                task_type="literature_review",
                status=status,
                config={},
                review_report=review_report,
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


def _save_url(task_id: uuid.UUID) -> str:
    return f"/api/v1/tasks/{task_id}/save-to-library"


class TestSaveTaskReferences:
    def test_happy_path_and_idempotent(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        first = client.post(_save_url(task_id), headers=headers)

        assert first.status_code == 201, first.text
        body = first.json()
        assert body["created"] == 2
        assert body["skipped"] == 0
        assert body["skipped_retracted"] == 0
        assert body["rejected"] == []

        # 幂等：第二次全部 skipped，不产生重复行
        second = client.post(_save_url(task_id), headers=headers)

        assert second.status_code == 201
        assert second.json()["created"] == 0
        assert second.json()["skipped"] == 2

    def test_skips_retracted_by_default(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        entries = [BIBLIOGRAPHY[0], RETRACTED_ENTRY]
        task_id = client.portal.call(partial(seed_task, user_id, bibliography=entries))

        response = client.post(_save_url(task_id), headers=headers)

        assert response.status_code == 201, response.text
        body = response.json()
        assert body["created"] == 1
        assert body["skipped_retracted"] == 1

    def test_partial_rejection_keeps_valid_entries(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        entries = [BIBLIOGRAPHY[0], ENTRY_MISSING_YEAR]
        task_id = client.portal.call(partial(seed_task, user_id, bibliography=entries))

        response = client.post(_save_url(task_id), headers=headers)

        assert response.status_code == 201, response.text
        body = response.json()
        assert body["created"] == 1
        assert len(body["rejected"]) == 1
        assert body["rejected"][0]["title"] == ENTRY_MISSING_YEAR["title"]
        assert body["rejected"][0]["reason"]

    def test_all_rejected_returns_400_with_reasons(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, bibliography=[ENTRY_MISSING_YEAR]))

        response = client.post(_save_url(task_id), headers=headers)

        assert response.status_code == 400
        detail = response.json()["detail"]
        assert "无法入库" in detail
        assert ENTRY_MISSING_YEAR["title"] in detail

    def test_empty_bibliography_returns_400(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, bibliography=[]))

        response = client.post(_save_url(task_id), headers=headers)

        assert response.status_code == 400
        assert "参考文献" in response.json()["detail"]

    def test_task_without_report_returns_400(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, headers = make_user("alice")
        task_id = client.portal.call(partial(seed_task, user_id, with_report=False))

        response = client.post(_save_url(task_id), headers=headers)

        assert response.status_code == 400
        assert "综述报告" in response.json()["detail"] or "参考文献" in response.json()["detail"]

    def test_cross_user_returns_404(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        owner_id, _ = make_user("alice")
        _other_id, other_headers = make_user("bob")
        task_id = client.portal.call(seed_task, owner_id)

        response = client.post(_save_url(task_id), headers=other_headers)

        assert response.status_code == 404

    def test_requires_authentication(self, api_env: Any) -> None:
        client, seed_task, make_user = api_env
        user_id, _headers = make_user("alice")
        task_id = client.portal.call(seed_task, user_id)

        assert client.post(_save_url(task_id)).status_code == 401
