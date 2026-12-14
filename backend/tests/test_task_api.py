"""任务 API 契约测试（Plan 2 Task 5）。

覆盖：
- 创建/列表/详情、规划确认（revision 冲突）、pause/cancel 控制；
- retry-node 与 supply-input 的参数校验；
- 401 未认证、404 跨用户访问、未知字段拒绝；
- 事件回放 after/next_event_id 语义。

测试使用文件型 SQLite（WAL）与 TestClient 的 portal 事件循环，
后台规划/执行任务与 HTTP 请求共享同一事件循环。
"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.db.models  # noqa: F401  确保全部 ORM 注册到 Base.metadata
from app.db.base import Base
from app.db.session import get_db
from app.orchestration.agents.planner import PlannerAgent
from app.orchestration.base_agent import BaseAgent
from app.orchestration.contracts import STATUS_GROUPS, TaskStatus
from app.orchestration.events import InMemoryEventPublisher
from app.orchestration.runtime import RuntimeContainer
from app.orchestration.services.task_execution import TaskExecution

# ===== 测试替身 =====


def _plan_payload() -> dict[str, Any]:
    return {
        "version": 1,
        "topic": "检索增强生成证据核验",
        "research_questions": [
            "RAG 如何提升证据可靠性？",
            "如何度量证据可追溯性？",
            "多智能体协作如何影响综述质量？",
        ],
        "search_queries": ["RAG evidence verification"],
        "acceptance_criteria": ["引用可回溯"],
        "nodes": [
            {"id": "n1", "type": "search", "title": "检索文献", "dependencies": []},
            {"id": "n2", "type": "extract", "title": "提取证据", "dependencies": ["n1"]},
            {"id": "n3", "type": "write", "title": "撰写综述", "dependencies": ["n2"]},
            {"id": "n4", "type": "validate", "title": "校验引用", "dependencies": ["n3"]},
            {"id": "n5", "type": "review", "title": "汇总复盘", "dependencies": ["n4"]},
        ],
    }


class _DeterministicPlanner(BaseAgent):
    @property
    def agent_type(self) -> str:
        return "planner"

    async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        from app.orchestration.contracts import TaskPlan

        plan = TaskPlan.model_validate(_plan_payload())
        return {
            "plan": plan.model_dump(mode="json"),
            "dag": PlannerAgent.build_dag(plan).to_dict(),
        }


class _RecordingExecutor(BaseAgent):
    def __init__(self, calls: list[dict[str, Any]] | None = None) -> None:
        super().__init__()
        self.calls = calls if calls is not None else []

    @property
    def agent_type(self) -> str:
        return "executor"

    async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(dict(input_data))
        return {"result": f"结果-{input_data['node_id']}"}


class _SlowExecutor(BaseAgent):
    """阻塞执行器：用于在任务 RUNNING 时验证 pause 控制。"""

    def __init__(self, delay: float = 5.0) -> None:
        super().__init__()
        self.delay = delay

    @property
    def agent_type(self) -> str:
        return "executor"

    async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        await asyncio.sleep(self.delay)
        return {"result": "slow"}


class _PassingValidator(BaseAgent):
    @property
    def agent_type(self) -> str:
        return "validator"

    async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        return {"passed": True, "score": 90.0, "checks": [], "retryable": False, "feedback": ""}


class _StaticReviewer(BaseAgent):
    @property
    def agent_type(self) -> str:
        return "reviewer"

    async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        return {
            "summary": "任务执行成功。",
            # ⚠️ 正文必须带 `[E1]`（Issue #30）：Issue #25 起 `_finish_reviewing`
            # 会跑引用一致性闸门，正文没有任何 [E#] 而参考文献有 1 条 → 任务
            # 直接判 failed。这个替身此前长期让整批 task_api / recovery 用例红。
            "final_markdown": (
                "# 检索增强生成证据核验\n\n"
                "## 摘要\n确定性测试复盘，证据见 [E1]。\n\n"
                "## 参考文献\n- [1] 测试文献 — https://arxiv.org/abs/2401.12341v1"
            ),
            "bibliography": [
                {
                    "index": 1,
                    "title": "测试文献",
                    "source_url": "https://arxiv.org/abs/2401.12341v1",
                }
            ],
            "scores": {"citation_traceability": 1.0},
            "issues": [],
            "stats": {
                "title": "检索增强生成证据核验",
                "abstract": "确定性测试复盘。",
                "total_logs": 0,
                "error_count": 0,
            },
        }


# ===== 夹具 =====


class _UnlimitedPlanService:
    """不限篇数的套餐服务 stub。

    本文件测任务归属与生命周期，不是计费。用 stub 而不是真 `PlanService`
    有两个好处：不需要 `plan` 表种子；不会因为免费档 1 篇/月把用例卡住。
    """

    async def check_and_consume_review(self, user_id: Any, **_kwargs: Any) -> None:
        return None

    async def require_feature(self, user_id: Any, feature: str, **_kwargs: Any) -> None:
        return None


@pytest.fixture
def api_env(tmp_path: Path) -> Iterator[Any]:
    """带独立文件型 SQLite 的 TestClient + 运行时安装助手。"""
    from app.main import app

    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'task-api.db'}",
        connect_args={"timeout": 10},
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    state = {"created": False}

    async def override_get_db():
        if not state["created"]:
            async with engine.begin() as connection:
                await connection.exec_driver_sql("PRAGMA journal_mode=WAL")
                await connection.run_sync(Base.metadata.create_all)
            state["created"] = True
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    client.__enter__()

    installed: list[RuntimeContainer] = []

    def install_runtime(
        *,
        planner: BaseAgent | None = None,
        executor: BaseAgent | None = None,
    ) -> TaskExecution:
        executor_agent = executor or _RecordingExecutor()
        validator = _PassingValidator()
        reviewer = _StaticReviewer()
        agents = {
            "executor": executor_agent,
            "validator": validator,
            "reviewer": reviewer,
        }

        def agent_factory(agent_type: str) -> Any:
            return agents[agent_type]

        container = RuntimeContainer(
            session_factory=session_factory,
            planner_factory=lambda: planner or _DeterministicPlanner(),
            agent_factory=agent_factory,
            event_publisher=InMemoryEventPublisher(),
        )
        execution = TaskExecution(container)
        app.state.container = container
        app.state.runtime = execution
        # Phase 2 计费：建任务会先查篇数。本文件测的是**任务归属/生命周期**，
        # 不是计费，所以注入「不限篇数」stub —— 否则免费档 1 篇/月会让
        # 需要建多个任务的用例（如归属隔离）全部撞 429。
        app.state.plan_service = _UnlimitedPlanService()
        installed.append(container)
        return execution

    yield client, install_runtime

    for container in installed:
        try:
            client.portal.call(container.close)
        except Exception:
            pass
    client.__exit__(None, None, None)
    app.dependency_overrides.clear()
    app.state.plan_service = None
    asyncio.run(engine.dispose())


# ===== 辅助函数 =====


def _register_and_login(client: TestClient, username: str) -> str:
    client.post(
        "/api/v1/auth/register",
        json={
            "username": username,
            "email": f"{username}@test.com",
            "password": "password123",
        },
    )
    resp = client.post(
        "/api/v1/auth/login",
        json={"account": username, "password": "password123"},
    )
    assert resp.status_code == 200
    return resp.json()["access_token"]


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _create(client: TestClient, token: str, **overrides: Any) -> Any:
    payload: dict[str, Any] = {
        "topic": "检索增强生成证据核验",
        "keywords": ["RAG", "证据核验"],
    }
    payload.update(overrides)
    return client.post("/api/v1/tasks", json=payload, headers=_auth(token))


def _wait_status(
    client: TestClient,
    token: str,
    task_id: str,
    expected: set[str],
    *,
    timeout: float = 5.0,
) -> dict[str, Any]:
    deadline = time.time() + timeout
    last: dict[str, Any] = {}
    while time.time() < deadline:
        resp = client.get(f"/api/v1/tasks/{task_id}", headers=_auth(token))
        assert resp.status_code == 200
        last = resp.json()
        if last["status"] in expected:
            return last
        time.sleep(0.01)
    raise AssertionError(f"等待状态 {expected} 超时，当前: {last.get('status')}")


# ===== 测试 =====


class TestAuthenticationRequired:
    def test_all_task_routes_require_token(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        missing = uuid.uuid4()

        assert (
            client.post("/api/v1/tasks", json={"topic": "测试主题", "keywords": ["k"]}).status_code
            == 401
        )
        assert client.get("/api/v1/tasks").status_code == 401
        assert client.get(f"/api/v1/tasks/{missing}").status_code == 401
        assert client.get(f"/api/v1/tasks/{missing}/events").status_code == 401
        assert (
            client.post(
                f"/api/v1/tasks/{missing}/control",
                json={"command": "pause"},
            ).status_code
            == 401
        )


class TestSynthesisStyleContract:
    """Issue #184：HTTP `TaskCreate` 必须接受 `synthesis_style`（Issue #87 编排层已支持）。

    回归背景：前端 `TaskCreateForm` 对 literature_review 任务总是携带
    `synthesis_style`，而 HTTP schema 漏声明 → `extra="forbid"` 返回 422，
    线上「新建任务」全量失败。本类同时锁 schema 默认/透传与 API 落 `task.config`。
    """

    def test_schema_defaults_and_contract_passthrough(self) -> None:
        from app.schemas.task import TaskCreate

        default = TaskCreate(topic="检索增强生成证据核验", keywords=["RAG"])
        assert default.to_contract().synthesis_style == "thematic"
        explicit = TaskCreate(
            topic="检索增强生成证据核验",
            keywords=["RAG"],
            synthesis_style="consensus_debate",
        )
        assert explicit.to_contract().synthesis_style == "consensus_debate"

    def test_create_accepts_synthesis_style_and_persists_to_config(self, api_env) -> None:
        from app.db.models.task import Task

        client, install_runtime = api_env
        execution = install_runtime()
        token = _register_and_login(client, "stylist")

        resp = _create(client, token, synthesis_style="consensus_debate")
        assert resp.status_code == 201
        task_id = uuid.UUID(resp.json()["task_id"])

        async def _read_config() -> dict[str, Any]:
            async with execution.container.session_factory() as session:
                task = await session.get(Task, task_id)
                assert task is not None
                return dict(task.config or {})

        config = client.portal.call(_read_config)
        assert config["synthesis_style"] == "consensus_debate"

    def test_create_rejects_unknown_synthesis_style(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "stylebad")
        resp = _create(client, token, synthesis_style="unknown_style")
        assert resp.status_code == 422


class TestCreateAndQuery:
    def test_create_persists_planning_and_lists(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "alice")

        resp = _create(client, token)
        assert resp.status_code == 201
        body = resp.json()
        task_id = body["task_id"]
        uuid.UUID(task_id)
        assert body["status"] == TaskStatus.PLANNING.value

        detail = _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})
        assert detail["plan_version"] == 1
        assert detail["revision"] == 1
        assert len(detail["subtasks"]) == 5
        assert detail["plan"]["topic"] == "检索增强生成证据核验"

        listing = client.get("/api/v1/tasks", headers=_auth(token))
        assert listing.status_code == 200
        items = listing.json()
        assert [item["task_id"] for item in items] == [task_id]

        paged = client.get("/api/v1/tasks?limit=1&skip=1", headers=_auth(token))
        assert paged.status_code == 200
        assert paged.json() == []

    def test_create_rejects_unknown_fields_and_short_topic(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "bob")

        unknown = _create(client, token, unexpected_field="x")
        assert unknown.status_code == 422

        short = _create(client, token, topic="短")
        assert short.status_code == 422

    def test_list_is_owner_scoped(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        alice = _register_and_login(client, "carol")
        bob = _register_and_login(client, "dave")

        first = _create(client, alice).json()["task_id"]
        second = _create(client, alice, topic="另一个文献综述主题").json()["task_id"]
        _wait_status(client, alice, first, {TaskStatus.WAITING_APPROVAL.value})
        _wait_status(client, alice, second, {TaskStatus.WAITING_APPROVAL.value})

        alice_items = client.get("/api/v1/tasks", headers=_auth(alice)).json()
        assert {item["task_id"] for item in alice_items} == {first, second}

        bob_items = client.get("/api/v1/tasks", headers=_auth(bob)).json()
        assert bob_items == []

    def test_list_reports_total_and_paginates(self, api_env) -> None:
        """分页契约：X-Total-Count 是过滤后的总数，两页不重不漏。

        没有这个头前端算不出总页数，只能显示第一页——线上 86 个任务
        会有 66 个永远看不到。
        """
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "pager")

        created = [
            _create(client, token, topic=f"分页任务 {index}").json()["task_id"]
            for index in range(3)
        ]
        for task_id in created:
            _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})

        first = client.get("/api/v1/tasks", headers=_auth(token), params={"limit": 2})
        assert first.status_code == 200
        assert first.headers["X-Total-Count"] == "3"
        assert len(first.json()) == 2

        second = client.get("/api/v1/tasks", headers=_auth(token), params={"limit": 2, "skip": 2})
        assert second.headers["X-Total-Count"] == "3"
        assert len(second.json()) == 1

        seen = {row["task_id"] for row in first.json()} | {row["task_id"] for row in second.json()}
        assert seen == set(created)

    def test_counts_and_status_group_filter(self, api_env) -> None:
        """计数与分组筛选必须同口径：点「待我确认 N」就该筛出 N 条。

        另需保证「全部」== 各分组之和：取消掉一个任务后，它必须落在
        `ended`（失败/已终止）分组里，而不是从所有分组里消失（Issue #188）。
        """
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "groupy")

        created = []
        for index in range(2):
            task_id = _create(client, token, topic=f"分组任务 {index}").json()["task_id"]
            _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})
            created.append(task_id)

        cancelled = client.post(
            f"/api/v1/tasks/{created[1]}/control",
            headers=_auth(token),
            json={"command": "cancel"},
        )
        assert cancelled.status_code == 200
        assert cancelled.json()["status"] == TaskStatus.CANCELLED.value

        counts = client.get("/api/v1/tasks/counts", headers=_auth(token))
        assert counts.status_code == 200
        body = counts.json()
        assert body["all"] == 2
        assert body["needs_me"] == 1
        assert body["active"] == 0
        assert body["done"] == 0
        assert body["ended"] == 1
        assert body["all"] == body["needs_me"] + body["active"] + body["done"] + body["ended"]

        needs = client.get(
            "/api/v1/tasks", headers=_auth(token), params={"status_group": "needs_me"}
        )
        assert needs.headers["X-Total-Count"] == "1"
        assert {row["task_id"] for row in needs.json()} == {created[0]}

        done = client.get("/api/v1/tasks", headers=_auth(token), params={"status_group": "done"})
        assert done.json() == []
        assert done.headers["X-Total-Count"] == "0"

        ended = client.get("/api/v1/tasks", headers=_auth(token), params={"status_group": "ended"})
        assert ended.headers["X-Total-Count"] == "1"
        assert {row["task_id"] for row in ended.json()} == {created[1]}

    def test_status_groups_partition_all_statuses(self) -> None:
        """四个操作分组必须覆盖全部状态且互不重叠（Issue #188 的根因是覆盖不全）。

        新增状态却忘了归组时，`all` 会永远大于各分组之和，且没有任何测试会红——
        这条断言就是那个缺口。
        """
        grouped: dict[str, str] = {}
        for group, statuses in STATUS_GROUPS.items():
            if statuses is None:
                continue
            for status in statuses:
                assert status not in grouped, f"{status} 同时属于 {grouped[status]} 与 {group}"
                grouped[status] = group

        assert set(STATUS_GROUPS) == {"all", "needs_me", "active", "done", "ended"}
        assert set(grouped) == {status.value for status in TaskStatus}

    def test_search_matches_title_and_escapes_wildcards(self, api_env) -> None:
        """搜索按标题过滤；`%` / `_` 必须是字面量，不能变成通配符。

        不转义的话搜 `%` 会命中全部任务，用户会以为搜索框坏了。
        """
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "searcher")

        hit_id = _create(client, token, topic="证据核验方法综述").json()["task_id"]
        _create(client, token, topic="另一个主题的综述研究")
        _wait_status(client, token, hit_id, {TaskStatus.WAITING_APPROVAL.value})

        hit = client.get("/api/v1/tasks", headers=_auth(token), params={"q": "证据核验"})
        assert hit.headers["X-Total-Count"] == "1"
        assert [row["task_id"] for row in hit.json()] == [hit_id]

        wildcard = client.get("/api/v1/tasks", headers=_auth(token), params={"q": "%"})
        assert wildcard.headers["X-Total-Count"] == "0"
        assert wildcard.json() == []

    def test_rejects_unknown_status_group(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "strict")

        resp = client.get(
            "/api/v1/tasks", headers=_auth(token), params={"status_group": "archived"}
        )
        assert resp.status_code == 422


class TestApproval:
    def test_approval_moves_to_running_and_completes(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "erin")
        task_id = _create(client, token).json()["task_id"]
        _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})

        approved = client.post(
            f"/api/v1/tasks/{task_id}/plan/approve",
            json={"revision": 1},
            headers=_auth(token),
        )
        assert approved.status_code == 200
        assert approved.json()["status"] == TaskStatus.RUNNING.value

        completed = _wait_status(client, token, task_id, {TaskStatus.COMPLETED.value})
        assert completed["review_report"]["summary"]
        assert all(subtask["status"] == "completed" for subtask in completed["subtasks"])

    def test_revision_conflict_returns_422(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "frank")
        task_id = _create(client, token).json()["task_id"]
        _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})

        conflict = client.post(
            f"/api/v1/tasks/{task_id}/plan/approve",
            json={"revision": 99},
            headers=_auth(token),
        )
        assert conflict.status_code == 422
        assert conflict.json()["error_code"] == "VALIDATION_ERROR"

    def test_cross_user_access_returns_404(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        alice = _register_and_login(client, "grace")
        bob = _register_and_login(client, "heidi")
        task_id = _create(client, alice).json()["task_id"]
        _wait_status(client, alice, task_id, {TaskStatus.WAITING_APPROVAL.value})

        assert client.get(f"/api/v1/tasks/{task_id}", headers=_auth(bob)).status_code == 404
        assert (
            client.post(
                f"/api/v1/tasks/{task_id}/plan/approve",
                json={"revision": 1},
                headers=_auth(bob),
            ).status_code
            == 404
        )
        assert (
            client.post(
                f"/api/v1/tasks/{task_id}/control",
                json={"command": "cancel"},
                headers=_auth(bob),
            ).status_code
            == 404
        )
        assert client.get(f"/api/v1/tasks/{task_id}/events", headers=_auth(bob)).status_code == 404


class TestControl:
    def test_cancel_from_waiting_approval(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "ivan")
        task_id = _create(client, token).json()["task_id"]
        _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})

        resp = client.post(
            f"/api/v1/tasks/{task_id}/control",
            json={"command": "cancel"},
            headers=_auth(token),
        )
        assert resp.status_code == 200
        assert resp.json()["status"] == TaskStatus.CANCELLED.value

    def test_pause_running_task(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime(executor=_SlowExecutor(delay=5.0))
        token = _register_and_login(client, "judy")
        task_id = _create(client, token).json()["task_id"]
        _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})
        client.post(
            f"/api/v1/tasks/{task_id}/plan/approve",
            json={"revision": 1},
            headers=_auth(token),
        )

        paused = client.post(
            f"/api/v1/tasks/{task_id}/control",
            json={"command": "pause"},
            headers=_auth(token),
        )
        assert paused.status_code == 200
        assert paused.json()["status"] == TaskStatus.PAUSED.value

        detail = client.get(f"/api/v1/tasks/{task_id}", headers=_auth(token))
        assert detail.json()["status"] == TaskStatus.PAUSED.value

    def test_retry_node_requires_node_id(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "ken")
        task_id = _create(client, token).json()["task_id"]

        resp = client.post(
            f"/api/v1/tasks/{task_id}/control",
            json={"command": "retry_node"},
            headers=_auth(token),
        )
        assert resp.status_code == 422

    def test_supply_input_requires_payload(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "luke")
        task_id = _create(client, token).json()["task_id"]

        resp = client.post(
            f"/api/v1/tasks/{task_id}/control",
            json={"command": "supply_input", "input": {}},
            headers=_auth(token),
        )
        assert resp.status_code == 422

    def test_unknown_command_returns_422(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "mona")
        task_id = _create(client, token).json()["task_id"]

        resp = client.post(
            f"/api/v1/tasks/{task_id}/control",
            json={"command": "explode"},
            headers=_auth(token),
        )
        assert resp.status_code == 422


class TestArtifacts:
    """Plan 3 Task 5：完成任务导出 Markdown/DOCX 并可 owner-scoped 下载。"""

    def test_completed_task_exports_downloadable_artifacts(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "wanda")
        task_id = _create(client, token).json()["task_id"]
        _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})
        client.post(
            f"/api/v1/tasks/{task_id}/plan/approve",
            json={"revision": 1},
            headers=_auth(token),
        )
        completed = _wait_status(client, token, task_id, {TaskStatus.COMPLETED.value})

        artifacts = completed["artifacts"]
        kinds = {item.get("kind") for item in artifacts}
        assert kinds == {"markdown", "docx"}
        for item in artifacts:
            assert item["sha256"] and item["size"] > 0
            assert item["download_name"].startswith("literature_review_")

        markdown = next(item for item in artifacts if item["kind"] == "markdown")
        response = client.get(
            f"/api/v1/tasks/{task_id}/artifacts/{markdown['artifact_id']}",
            headers=_auth(token),
        )
        assert response.status_code == 200
        assert "检索增强" in response.text
        assert "参考文献" in response.text

        docx_artifact = next(item for item in artifacts if item["kind"] == "docx")
        docx_response = client.get(
            f"/api/v1/tasks/{task_id}/artifacts/{docx_artifact['artifact_id']}",
            headers=_auth(token),
        )
        assert docx_response.status_code == 200
        assert docx_response.content[:2] == b"PK"  # DOCX = ZIP 容器

    def test_artifact_download_is_owner_scoped(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        owner = _register_and_login(client, "yara")
        intruder = _register_and_login(client, "zane")
        task_id = _create(client, owner).json()["task_id"]
        _wait_status(client, owner, task_id, {TaskStatus.WAITING_APPROVAL.value})
        client.post(
            f"/api/v1/tasks/{task_id}/plan/approve",
            json={"revision": 1},
            headers=_auth(owner),
        )
        completed = _wait_status(client, owner, task_id, {TaskStatus.COMPLETED.value})
        artifact_id = completed["artifacts"][0]["artifact_id"]

        assert (
            client.get(
                f"/api/v1/tasks/{task_id}/artifacts/{artifact_id}",
                headers=_auth(intruder),
            ).status_code
            == 404
        )
        for bad_id in ("not-a-real-id", "a" * 31):
            assert (
                client.get(
                    f"/api/v1/tasks/{task_id}/artifacts/{bad_id}",
                    headers=_auth(owner),
                ).status_code
                == 404
            )


class TestEvents:
    def test_events_replay_after_id(self, api_env) -> None:
        client, install_runtime = api_env
        install_runtime()
        token = _register_and_login(client, "nina")
        task_id = _create(client, token).json()["task_id"]
        _wait_status(client, token, task_id, {TaskStatus.WAITING_APPROVAL.value})
        client.post(
            f"/api/v1/tasks/{task_id}/plan/approve",
            json={"revision": 1},
            headers=_auth(token),
        )
        _wait_status(client, token, task_id, {TaskStatus.COMPLETED.value})

        page = client.get(f"/api/v1/tasks/{task_id}/events?after=0", headers=_auth(token))
        assert page.status_code == 200
        body = page.json()
        event_ids = [event["event_id"] for event in body["events"]]
        assert event_ids
        assert event_ids == sorted(event_ids)
        assert body["next_event_id"] == event_ids[-1]

        tail = client.get(
            f"/api/v1/tasks/{task_id}/events?after={body['next_event_id']}",
            headers=_auth(token),
        ).json()
        assert tail["events"] == []
        assert tail["next_event_id"] == body["next_event_id"]


class TestSnapshotReasonAndPermissions:
    """M0-3：GET /tasks/{id} 对 owner 与工作区成员透出原因与 preset，对非成员仍返回 404。"""

    def test_get_snapshot_exposes_waiting_reason_error_and_preset_for_owner_and_workspace_member(
        self, api_env
    ) -> None:
        from app.collaboration.services.workspace_service import WorkspaceService
        from app.db.models.task import Task
        from app.main import app

        class _FailingPlanner(BaseAgent):
            @property
            def agent_type(self) -> str:
                return "planner"

            async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
                raise ValueError("规划模型不可用")

        client, install_runtime = api_env
        install_runtime(planner=_FailingPlanner())

        owner_token = _register_and_login(client, "ws_reason_owner")
        member_token = _register_and_login(client, "ws_reason_member")

        owner_id = uuid.UUID(client.get("/api/v1/auth/me", headers=_auth(owner_token)).json()["id"])
        member_id = uuid.UUID(
            client.get("/api/v1/auth/me", headers=_auth(member_token)).json()["id"]
        )

        # 1) 创建带 preset 的任务，规划失败进入 waiting_human
        created = _create(
            client,
            owner_token,
            workflow_preset="research_gaps",
            topic="研究空白分析等待原因测试",
            keywords=["LLM", "gap"],
        )
        assert created.status_code == 201, created.text
        task_id = created.json()["task_id"]
        waiting_snap = _wait_status(client, owner_token, task_id, {TaskStatus.WAITING_HUMAN.value})
        assert waiting_snap["workflow_preset"] == "research_gaps"
        assert waiting_snap["waiting_reason"] and "规划失败" in waiting_snap["waiting_reason"]
        assert waiting_snap["error"] is None

        # 2) 将任务挂入工作区，工作区成员仅调用 GET /tasks/{id} 也能直接看到 waiting_reason
        session_factory = app.state.container.session_factory

        async def _attach_workspace() -> None:
            ws_service = WorkspaceService(session_factory)
            ws = await ws_service.create(
                owner_id, name="协作组", slug=f"ws-{uuid.uuid4().hex[:6]}", seat_limit=5
            )
            invite = await ws_service.create_invite(owner_id, ws.id, role="member")
            await ws_service.accept_invite(member_id, invite.code)
            async with session_factory() as session:
                task = await session.get(Task, uuid.UUID(task_id))
                assert task is not None
                task.workspace_id = ws.id
                await session.commit()

        client.portal.call(_attach_workspace)

        member_resp = client.get(f"/api/v1/tasks/{task_id}", headers=_auth(member_token))
        assert member_resp.status_code == 200
        member_snap = member_resp.json()
        assert member_snap["workflow_preset"] == "research_gaps"
        assert member_snap["waiting_reason"] and "规划失败" in member_snap["waiting_reason"]
        assert member_snap["error"] is None

        # 3) 模拟任务处于 failed 状态时，应透出 error 且 waiting_reason 为 None
        async def _mark_failed() -> None:
            async with session_factory() as session:
                task = await session.get(Task, uuid.UUID(task_id))
                assert task is not None
                task.status = TaskStatus.FAILED.value
                task.config = {**(task.config or {}), "_error": "引用一致性校验未通过：缺少 [E3]"}
                await session.commit()

        client.portal.call(_mark_failed)

        failed_snap = client.get(f"/api/v1/tasks/{task_id}", headers=_auth(member_token)).json()
        assert failed_snap["status"] == TaskStatus.FAILED.value
        assert failed_snap["error"] == "引用一致性校验未通过：缺少 [E3]"
        assert failed_snap["waiting_reason"] is None

    def test_get_snapshot_with_reasons_still_returns_404_for_outsider(self, api_env) -> None:
        class _FailingPlanner(BaseAgent):
            @property
            def agent_type(self) -> str:
                return "planner"

            async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
                raise ValueError("绝密内部原因")

        client, install_runtime = api_env
        install_runtime(planner=_FailingPlanner())
        owner_token = _register_and_login(client, "ws_iso_owner")
        outsider_token = _register_and_login(client, "ws_iso_outsider")

        task_id = _create(client, owner_token).json()["task_id"]
        _wait_status(client, owner_token, task_id, {TaskStatus.WAITING_HUMAN.value})

        outsider_resp = client.get(f"/api/v1/tasks/{task_id}", headers=_auth(outsider_token))
        assert outsider_resp.status_code == 404
        assert "绝密内部原因" not in outsider_resp.text
