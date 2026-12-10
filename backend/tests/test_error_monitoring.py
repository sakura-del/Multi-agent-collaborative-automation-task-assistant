"""前后端异常监控、脱敏力度与推广渠道归因测试（Issue #168）。

覆盖三块：
1. `error_scrub` 的脱敏规则（认证头/常见密钥格式/查询串/字典敏感键/截断）与指纹归一化；
2. `POST /api/v1/telemetry/errors` 的匿名/登录上报、字段校验、入库前二次脱敏；
3. 管理端 `/admin/console/errors` 聚合与 `/admin/console/funnel` 的 utm_source 渠道拆解；
4. `create_app()` 注册的全局 Exception handler：未捕获异常 → 脱敏落库 + 统一 500 JSON。
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

import app.db.models  # noqa: F401  （注册全部 ORM 表到 Base.metadata）
import app.db.session as session_module
import app.main as main_module
from app.api.deps import get_current_admin_user
from app.api.v1.endpoints import admin_console, monitoring
from app.core.error_scrub import REDACTED, fingerprint_of, scrub_context, scrub_text
from app.core.exceptions import AppException
from app.core.security import create_access_token
from app.db.base import Base
from app.db.models.analytics import AnalyticsEvent
from app.db.models.error_report import ErrorReport
from app.db.models.user import User
from app.db.session import get_db

# ---------------------------------------------------------------------------
# 通用 fixture：内存 SQLite + 独立 FastAPI（只挂被测算子） + 管理端依赖覆盖
# ---------------------------------------------------------------------------


@pytest.fixture
def env() -> Any:
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def _setup() -> None:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(_setup())

    async def _get_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    admin = User(
        id=uuid.uuid4(),
        username="admin",
        email="admin@example.com",
        password_hash="x",
        role="admin",
        is_active=True,
    )

    application = FastAPI()
    application.include_router(monitoring.router, prefix="/api/v1")
    application.include_router(admin_console.router, prefix="/api/v1")

    @application.exception_handler(AppException)
    async def _handle_app(_: Any, exc: AppException) -> Any:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error_code": exc.error_code,
                "message": exc.message,
                "details": exc.details,
            },
        )

    application.dependency_overrides[get_db] = _get_db
    application.dependency_overrides[get_current_admin_user] = lambda: admin
    application.state.factory = factory
    application.state.admin = admin
    application.state.client = TestClient(application)
    return application


def _make_user(env: Any, name: str) -> User:
    async def _create() -> User:
        async with env.state.factory() as session:
            user = User(
                username=name,
                email=f"{name}@example.com",
                password_hash="x",
                is_active=True,
            )
            session.add(user)
            await session.commit()
            await session.refresh(user)
            return user

    return asyncio.run(_create())


def _add_event(
    env: Any,
    event_name: str,
    *,
    visitor_id: str = "visitor-1",
    user_id: uuid.UUID | None = None,
    meta: dict[str, Any] | None = None,
) -> None:
    async def _insert() -> None:
        async with env.state.factory() as session:
            session.add(
                AnalyticsEvent(
                    event_name=event_name,
                    visitor_id=visitor_id,
                    user_id=user_id,
                    path="/landing",
                    meta=meta,
                )
            )
            await session.commit()

    asyncio.run(_insert())


def _list_reports(env: Any) -> list[ErrorReport]:
    async def _query() -> list[ErrorReport]:
        from sqlalchemy import select

        async with env.state.factory() as session:
            rows = (await session.execute(select(ErrorReport))).scalars().all()
            return list(rows)

    return asyncio.run(_query())


# ---------------------------------------------------------------------------
# 1. 脱敏与指纹
# ---------------------------------------------------------------------------


class TestErrorScrub:
    """脱敏是「纵深防御」的第二道：直接 POST 接口的人也不能把密钥写进库。"""

    def test_bearer_and_common_key_formats_are_redacted(self) -> None:
        text = (
            "Authorization: Bearer abcdefghijklmnop "
            "openai=sk-abcdefgh12345678 github=ghp_abcdefghijklmnop "
            "google=AIzaabcdefghijklmnop"
        )
        scrubbed = scrub_text(text)
        assert REDACTED in scrubbed
        for secret in ("abcdefghijklmnop", "sk-abcdefgh12345678", "ghp_abcdefghijklmnop"):
            assert secret not in scrubbed

    def test_query_secret_parameter_is_redacted(self) -> None:
        scrubbed = scrub_text("GET /api/v1/x?token=abc123secret&page=2 failed")
        assert "abc123secret" not in scrubbed
        assert "token=[REDACTED]" in scrubbed
        assert "page=2" in scrubbed

    def test_pem_private_key_is_redacted(self) -> None:
        body = (
            "-----BEGIN PRIVATE KEY-----\n"
            "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n"
            "-----END PRIVATE KEY-----"
        )
        scrubbed = scrub_text(f"load failed: {body}")
        assert "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC" not in scrubbed
        assert "REDACTED-PRIVATE-KEY" in scrubbed

    def test_long_text_is_truncated(self) -> None:
        scrubbed = scrub_text("x" * 500, max_chars=100)
        assert len(scrubbed) <= 120
        assert scrubbed.endswith("…(truncated)")

    def test_context_dict_sensitive_keys_are_redacted(self) -> None:
        scrubbed = scrub_context(
            {
                "password": "hunter2",
                "nested": {"api_key": "sk-abcdefgh12345678", "safe": "hello"},
                "authorization": "Bearer abcdefghijklmnop",
                "count": 3,
            }
        )
        assert scrubbed["password"] == REDACTED
        assert scrubbed["authorization"] == REDACTED
        assert scrubbed["nested"]["api_key"] == REDACTED
        assert scrubbed["nested"]["safe"] == "hello"
        assert scrubbed["count"] == 3

    def test_context_depth_is_limited(self) -> None:
        deep: dict[str, Any] = {}
        cursor = deep
        for _ in range(10):
            cursor["n"] = {}
            cursor = cursor["n"]
        scrubbed = scrub_context(deep)
        assert "TRUNCATED-DEPTH" in str(scrubbed)

    def test_fingerprint_normalizes_ids(self) -> None:
        first = fingerprint_of(
            source="frontend",
            error_type="TypeError",
            message="task 123e4567-e89b-12d3-a456-426614174000 failed at 987654",
            route="/tasks/:id",
        )
        second = fingerprint_of(
            source="frontend",
            error_type="TypeError",
            message="task aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee failed at 123456",
            route="/tasks/:id",
        )
        assert first == second

    def test_fingerprint_distinguishes_source_and_type(self) -> None:
        base = fingerprint_of(source="frontend", error_type="Error", message="boom")
        assert base != fingerprint_of(source="backend", error_type="Error", message="boom")
        assert base != fingerprint_of(source="frontend", error_type="TypeError", message="boom")


# ---------------------------------------------------------------------------
# 2. 前端上报端点
# ---------------------------------------------------------------------------


class TestClientErrorReport:
    """`POST /api/v1/telemetry/errors`：匿名可报、登录归因、入库前二次脱敏。"""

    def test_anonymous_report_is_stored_with_redacted_message(self, env: Any) -> None:
        response = env.state.client.post(
            "/api/v1/telemetry/errors",
            json={
                "error_type": "TypeError",
                "message": "上报失败 sk-abcdefgh12345678",
                "stack": "Authorization: Bearer abcdefghijklmnop\n at main.ts:1",
                "route": "TaskDetail",
                "app_version": "0.6.0",
                "visitor_id": f"visitor-{uuid.uuid4().hex[:8]}",
                "context": {"api_key": "sk-abcdefgh12345678", "safe": "ok"},
            },
        )
        assert response.status_code == 202
        assert response.json() == {"accepted": True}

        reports = _list_reports(env)
        assert len(reports) == 1
        report = reports[0]
        assert report.source == "frontend"
        assert len(report.fingerprint) == 32
        assert "sk-abcdefgh12345678" not in report.message
        assert REDACTED in report.message
        assert report.stack is not None and "abcdefghijklmnop" not in report.stack
        assert report.context == {"api_key": REDACTED, "safe": "ok"}
        assert report.user_id is None

    def test_bearer_token_attributes_report_to_user(self, env: Any) -> None:
        user = _make_user(env, "reporter")
        response = env.state.client.post(
            "/api/v1/telemetry/errors",
            headers={"Authorization": f"Bearer {create_access_token(str(user.id))}"},
            json={"error_type": "Error", "message": "boom"},
        )
        assert response.status_code == 202
        assert _list_reports(env)[0].user_id == user.id

    def test_unknown_or_expired_token_does_not_block_reporting(self, env: Any) -> None:
        response = env.state.client.post(
            "/api/v1/telemetry/errors",
            headers={"Authorization": "Bearer not-a-real-token"},
            json={"error_type": "Error", "message": "boom"},
        )
        assert response.status_code == 202
        assert _list_reports(env)[0].user_id is None

    @pytest.mark.parametrize(
        "payload",
        [
            {"error_type": "Error"},  # 缺 message
            {"error_type": "Error", "message": ""},  # 空 message
            {"error_type": "Error", "message": "x", "unexpected": 1},  # extra=forbid
            {"error_type": "E" * 129, "message": "x"},  # 类型名超长
            {"error_type": "Error", "message": "x", "visitor_id": "abc"},  # 访客 ID 太短
        ],
    )
    def test_invalid_payload_is_rejected(self, env: Any, payload: dict[str, Any]) -> None:
        response = env.state.client.post("/api/v1/telemetry/errors", json=payload)
        assert response.status_code == 422
        assert _list_reports(env) == []


# ---------------------------------------------------------------------------
# 3. 管理端聚合与渠道拆解
# ---------------------------------------------------------------------------


class TestAdminErrorGroups:
    """`GET /admin/console/errors`：同指纹聚合，展示消息/路由/版本。"""

    def test_groups_same_fingerprint_and_filters_source(self, env: Any) -> None:
        client = env.state.client
        for _ in range(3):
            assert (
                client.post(
                    "/api/v1/telemetry/errors",
                    json={
                        "error_type": "TypeError",
                        "message": "cannot read properties of undefined",
                        "route": "PlanView",
                        "app_version": "0.6.0",
                    },
                ).status_code
                == 202
            )
        assert (
            client.post(
                "/api/v1/telemetry/errors",
                json={"error_type": "RangeError", "message": "different bug"},
            ).status_code
            == 202
        )

        # 直接写入一条 backend 来源记录（模拟全局 handler 落库）
        async def _add_backend() -> None:
            async with env.state.factory() as session:
                session.add(
                    ErrorReport(
                        fingerprint=fingerprint_of(
                            source="backend", error_type="RuntimeError", message="db down"
                        ),
                        source="backend",
                        error_type="RuntimeError",
                        message="db down",
                    )
                )
                await session.commit()

        asyncio.run(_add_backend())

        response = client.get("/api/v1/admin/console/errors", params={"days": 7})
        assert response.status_code == 200
        body = response.json()
        assert body["total_reports"] == 5
        assert len(body["groups"]) == 3
        top = body["groups"][0]
        assert top["count"] == 3
        assert top["source"] == "frontend"
        assert top["error_type"] == "TypeError"
        assert top["route"] == "PlanView"
        assert top["app_version"] == "0.6.0"

        backend_only = client.get(
            "/api/v1/admin/console/errors", params={"days": 7, "source": "backend"}
        )
        assert backend_only.status_code == 200
        assert backend_only.json()["total_reports"] == 1
        assert backend_only.json()["groups"][0]["source"] == "backend"


class TestFunnelChannels:
    """`GET /admin/console/funnel` 按 `meta.utm_source` 拆渠道（Issue #168 验收 b）。"""

    def test_channels_are_aggregated_by_utm_source(self, env: Any) -> None:
        zhihu = _make_user(env, "zhihu_user")
        xhs = _make_user(env, "xhs_user")
        _add_event(env, "landing_view", visitor_id="v-zhihu-1", meta={"utm_source": "zhihu"})
        _add_event(
            env,
            "auth_success",
            visitor_id="v-zhihu-1",
            user_id=zhihu.id,
            meta={"utm_source": "zhihu"},
        )
        _add_event(
            env,
            "task_created",
            visitor_id="v-zhihu-1",
            user_id=zhihu.id,
            meta={"utm_source": "zhihu"},
        )
        _add_event(
            env,
            "task_completed",
            visitor_id="v-zhihu-1",
            user_id=zhihu.id,
            meta={"utm_source": "zhihu"},
        )
        _add_event(env, "landing_view", visitor_id="v-xhs-1", meta={"utm_source": "xiaohongshu"})
        _add_event(
            env,
            "auth_success",
            visitor_id="v-xhs-1",
            user_id=xhs.id,
            meta={"utm_source": "xiaohongshu"},
        )
        # 直接访问：无 utm_source
        _add_event(env, "landing_view", visitor_id="v-direct-1", meta=None)

        response = env.state.client.get("/api/v1/admin/console/funnel", params={"days": 30})
        assert response.status_code == 200
        channels = {item["utm_source"]: item for item in response.json()["channels"]}
        assert set(channels) >= {"zhihu", "xiaohongshu", ""}
        assert channels["zhihu"] == {
            "utm_source": "zhihu",
            "visitors": 1,
            "registered_users": 1,
            "task_creators": 1,
            "task_completed_users": 1,
        }
        assert channels["xiaohongshu"]["registered_users"] == 1
        assert channels["xiaohongshu"]["task_creators"] == 0
        assert channels[""]["visitors"] == 1
        assert channels[""]["registered_users"] == 0

    def test_channel_counts_are_deduplicated(self, env: Any) -> None:
        user = _make_user(env, "dedup_user")
        for _ in range(3):
            _add_event(env, "landing_view", visitor_id="v-same", meta={"utm_source": "zhihu"})
            _add_event(
                env,
                "auth_success",
                visitor_id="v-same",
                user_id=user.id,
                meta={"utm_source": "zhihu"},
            )
        response = env.state.client.get("/api/v1/admin/console/funnel", params={"days": 7})
        channels = {item["utm_source"]: item for item in response.json()["channels"]}
        assert channels["zhihu"]["visitors"] == 1
        assert channels["zhihu"]["registered_users"] == 1


# ---------------------------------------------------------------------------
# 4. 全局兜底 Exception handler（create_app 真实注册）
# ---------------------------------------------------------------------------


class _FakeRoute:
    path = "/api/v1/boom"


class TestGlobalExceptionHandler:
    """未捕获异常 → 脱敏落库（source=backend）+ 统一 500 JSON（不泄漏堆栈）。"""

    def test_unhandled_exception_is_recorded_and_returns_500(self, monkeypatch: Any) -> None:
        from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

        async def _setup() -> None:
            async with engine.begin() as connection:
                await connection.run_sync(Base.metadata.create_all)

        asyncio.run(_setup())
        monkeypatch.setattr(session_module, "AsyncSessionLocal", factory)

        application = main_module.create_app()

        async def _boom() -> None:
            raise RuntimeError("explode with sk-abcdefgh12345678")

        application.add_api_route("/api/v1/boom", _boom, methods=["GET"])
        client = TestClient(application, raise_server_exceptions=False)
        response = client.get("/api/v1/boom")

        assert response.status_code == 500
        body = response.json()
        assert body["error_code"] == "INTERNAL_ERROR"
        assert body["message"] == "服务器内部错误，请稍后重试"
        assert "Traceback" not in response.text
        assert "sk-abcdefgh12345678" not in response.text

        async def _query() -> list[ErrorReport]:
            from sqlalchemy import select

            async with factory() as session:
                return list((await session.execute(select(ErrorReport))).scalars().all())

        reports = asyncio.run(_query())
        assert len(reports) == 1
        report = reports[0]
        assert report.source == "backend"
        assert report.status_code == 500
        assert report.error_type == "RuntimeError"
        assert "sk-abcdefgh12345678" not in (report.message + (report.stack or ""))
        assert REDACTED in report.message
        assert report.path == "/api/v1/boom"

    def test_monitoring_failure_does_not_break_500_response(self, monkeypatch: Any) -> None:
        """监控写库崩了也必须返回统一 500，而不是把异常抛给用户。"""

        async def _explode(*_: Any, **__: Any) -> None:
            raise RuntimeError("monitoring down")

        monkeypatch.setattr(main_module.monitoring_service, "record_unhandled_exception", _explode)
        application = main_module.create_app()

        async def _boom() -> None:
            raise ValueError("business bug")

        application.add_api_route("/api/v1/boom2", _boom, methods=["GET"])
        client = TestClient(application, raise_server_exceptions=False)
        response = client.get("/api/v1/boom2")

        assert response.status_code == 500
        assert response.json()["error_code"] == "INTERNAL_ERROR"
