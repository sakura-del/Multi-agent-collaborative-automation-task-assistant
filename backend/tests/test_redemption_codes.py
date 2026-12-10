"""兑换码核销测试（Issue #167 Phase A：最小可用自助变现闭环）。

## 本文件锁定的行为

| 行为 | 断言 |
| --- | --- |
| 生成 → 核销 → 套餐生效 | `/usage` 的 `plan_id` / `monthly_reviews` 变成新套餐 |
| 一张码只能核销一次 | 第二次 409 `REDEMPTION_CODE_USED` |
| 过期码不可核销 | 400 `REDEMPTION_CODE_EXPIRED` |
| 作废码不可核销 | 409 `REDEMPTION_CODE_REVOKED` |
| 乱填的码 | 400 `REDEMPTION_CODE_INVALID`（不区分「格式错/查无此码」，避免枚举预言机） |
| 非管理员不能生成/查看 | 403 |
| 同套餐续期不损失剩余天数 | 新到期日 = 旧到期日 + duration_days |
| 明文不落库 | 库里只有 64 位 sha256；明文不再出现 |

**并发只有一个赢**由 PostgreSQL 行锁 + 条件更新保证，单测用 SQLite 无法真并发验证；
这里验证的是「条件更新成功后第二次必失败」的串行等价路径，真实并发留生产验收。
"""

from __future__ import annotations

import asyncio
import json
import re
import uuid
from collections.abc import AsyncIterator
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

import app.db.models  # noqa: F401
from app.api.v1.endpoints import billing as billing_endpoint
from app.billing.services.plan_service import PlanService
from app.core.exceptions import AppException
from app.core.security import create_access_token
from app.db.base import Base
from app.db.models.billing import SEED_PLANS, Plan, RedemptionCode
from app.db.models.user import User
from app.db.session import get_db

CODE_RE = re.compile(r"^VP-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$")


@pytest.fixture
def env() -> Any:
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def _setup() -> None:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with factory() as session:
            for spec in SEED_PLANS:
                session.add(Plan(**spec, is_active=True))
            await session.commit()

    asyncio.run(_setup())

    async def _get_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    application = FastAPI()
    application.include_router(billing_endpoint.router, prefix="/api/v1")

    @application.exception_handler(AppException)
    async def _handle(_: Any, exc: AppException) -> Any:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error_code": exc.error_code,
                "message": exc.message,
                "details": exc.details,
            },
        )

    application.dependency_overrides[get_db] = _get_db
    application.state.factory = factory
    application.state.client = TestClient(application)
    return application


async def _make_user(factory, name: str, *, role: str = "user") -> User:
    async with factory() as session:
        user = User(
            username=name,
            email=f"{name}@example.com",
            password_hash="x",
            is_active=True,
            role=role,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


def _user(env, name: str, *, role: str = "user") -> User:
    return asyncio.run(_make_user(env.state.factory, name, role=role))


def _headers(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user.id))}"}


def _generate(env, admin: User, **overrides: Any) -> Any:
    payload: dict[str, Any] = {
        "plan_id": "student",
        "count": 1,
        "duration_days": 30,
        **overrides,
    }
    return env.state.client.post(
        "/api/v1/billing/redemption-codes", headers=_headers(admin), json=payload
    )


def _code(env, admin: User, **overrides: Any) -> str:
    resp = _generate(env, admin, **overrides)
    assert resp.status_code == 201, resp.text
    return resp.json()["codes"][0]


class TestGenerate:
    def test_admin_can_generate_batch(self, env) -> None:
        admin = _user(env, "rc-admin1", role="admin")
        resp = _generate(env, admin, count=3)
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert len(body["codes"]) == 3
        assert len(set(body["codes"])) == 3
        assert all(CODE_RE.match(code) for code in body["codes"])
        assert body["batch_id"]
        assert all(item["status"] == "unused" for item in body["items"])

    def test_plaintext_is_not_stored(self, env) -> None:
        admin = _user(env, "rc-admin2", role="admin")
        plaintext = _code(env, admin)
        stored = asyncio.run(_all_codes(env.state.factory))
        assert len(stored) == 1
        row = stored[0]
        assert row.code_hash != plaintext
        assert re.fullmatch(r"[0-9a-f]{64}", row.code_hash)
        assert plaintext not in json.dumps(
            {c.name: getattr(row, c.name) for c in row.__table__.columns}, default=str
        )
        assert row.code_hint.endswith(plaintext[-4:])

    def test_non_admin_cannot_generate(self, env) -> None:
        user = _user(env, "rc-user1")
        resp = _generate(env, user)
        assert resp.status_code == 403

    def test_unknown_plan_rejected(self, env) -> None:
        admin = _user(env, "rc-admin3", role="admin")
        resp = _generate(env, admin, plan_id="no-such-plan")
        assert resp.status_code == 404

    def test_list_and_revoke(self, env) -> None:
        admin = _user(env, "rc-admin4", role="admin")
        plaintext = _code(env, admin)
        listed = env.state.client.get("/api/v1/billing/redemption-codes", headers=_headers(admin))
        assert listed.status_code == 200, listed.text
        rows = listed.json()
        assert len(rows) == 1
        code_id = rows[0]["code_id"]
        assert rows[0]["code_hint"].endswith(plaintext[-4:])

        revoked = env.state.client.post(
            f"/api/v1/billing/redemption-codes/{code_id}/revoke", headers=_headers(admin)
        )
        assert revoked.status_code == 200, revoked.text
        assert revoked.json()["status"] == "revoked"

        filtered = env.state.client.get(
            "/api/v1/billing/redemption-codes?status=revoked", headers=_headers(admin)
        )
        assert filtered.status_code == 200
        assert [r["status"] for r in filtered.json()] == ["revoked"]


class TestRedeem:
    def test_redeem_upgrades_plan(self, env) -> None:
        admin = _user(env, "rc-admin5", role="admin")
        user = _user(env, "rc-user5")
        plaintext = _code(env, admin, plan_id="pro", duration_days=15)

        resp = env.state.client.post(
            "/api/v1/billing/redeem", headers=_headers(user), json={"code": plaintext}
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["plan_id"] == "pro"
        assert body["plan_name"]
        assert body["duration_days"] == 15
        assert body["source"] == "redeem"
        start = datetime.fromisoformat(body["period_start"])
        end = datetime.fromisoformat(body["period_end"])
        assert (end - start).days == 15

        usage = env.state.client.get("/api/v1/billing/usage", headers=_headers(user))
        assert usage.status_code == 200, usage.text
        assert usage.json()["plan_id"] == "pro"

    def test_redeem_is_single_use(self, env) -> None:
        admin = _user(env, "rc-admin6", role="admin")
        user = _user(env, "rc-user6")
        plaintext = _code(env, admin)

        first = env.state.client.post(
            "/api/v1/billing/redeem", headers=_headers(user), json={"code": plaintext}
        )
        assert first.status_code == 200, first.text
        second = env.state.client.post(
            "/api/v1/billing/redeem", headers=_headers(user), json={"code": plaintext}
        )
        assert second.status_code == 409, second.text
        assert second.json()["error_code"] == "REDEMPTION_CODE_USED"

    def test_redeem_lowercase_and_hyphen_variants(self, env) -> None:
        """用户手抄时常把连字符丢掉/改大小写：规范化后应同样可核销。"""
        admin = _user(env, "rc-admin7", role="admin")
        user = _user(env, "rc-user7")
        plaintext = _code(env, admin)
        variant = plaintext.replace("-", "").lower()
        resp = env.state.client.post(
            "/api/v1/billing/redeem", headers=_headers(user), json={"code": variant}
        )
        assert resp.status_code == 200, resp.text

    def test_expired_code_rejected(self, env) -> None:
        admin = _user(env, "rc-admin8", role="admin")
        user = _user(env, "rc-user8")
        plaintext = _code(env, admin, expires_at="2020-01-01T00:00:00Z")
        resp = env.state.client.post(
            "/api/v1/billing/redeem", headers=_headers(user), json={"code": plaintext}
        )
        assert resp.status_code == 400, resp.text
        assert resp.json()["error_code"] == "REDEMPTION_CODE_EXPIRED"

    def test_revoked_code_rejected(self, env) -> None:
        admin = _user(env, "rc-admin9", role="admin")
        user = _user(env, "rc-user9")
        resp = _generate(env, admin)
        code_id = resp.json()["items"][0]["code_id"]
        env.state.client.post(
            f"/api/v1/billing/redemption-codes/{code_id}/revoke", headers=_headers(admin)
        )
        redeem = env.state.client.post(
            "/api/v1/billing/redeem",
            headers=_headers(user),
            json={"code": resp.json()["codes"][0]},
        )
        assert redeem.status_code == 409, redeem.text
        assert redeem.json()["error_code"] == "REDEMPTION_CODE_REVOKED"

    def test_invalid_code_rejected(self, env) -> None:
        user = _user(env, "rc-user10")
        resp = env.state.client.post(
            "/api/v1/billing/redeem", headers=_headers(user), json={"code": "VP-AAAA-BBBB-CCCC"}
        )
        assert resp.status_code == 400, resp.text
        assert resp.json()["error_code"] == "REDEMPTION_CODE_INVALID"

    def test_requires_login(self, env) -> None:
        resp = env.state.client.post("/api/v1/billing/redeem", json={"code": "VP-AAAA-BBBB-CCCC"})
        assert resp.status_code == 401

    def test_same_plan_redeem_extends_period_end(self, env) -> None:
        admin = _user(env, "rc-admin11", role="admin")
        user = _user(env, "rc-user11")
        asyncio.run(PlanService(env.state.factory).subscribe(user.id, "student", days=30))
        before = env.state.client.get("/api/v1/billing/usage", headers=_headers(user)).json()
        old_end = datetime.fromisoformat(before["period_end"])

        plaintext = _code(env, admin, plan_id="student", duration_days=30)
        resp = env.state.client.post(
            "/api/v1/billing/redeem", headers=_headers(user), json={"code": plaintext}
        )
        assert resp.status_code == 200, resp.text
        new_end = datetime.fromisoformat(resp.json()["period_end"])
        assert new_end - old_end == timedelta(days=30)

    def test_redeem_different_plan_cancels_old_subscription(self, env) -> None:
        admin = _user(env, "rc-admin12", role="admin")
        user = _user(env, "rc-user12")
        asyncio.run(PlanService(env.state.factory).subscribe(user.id, "student", days=30))
        plaintext = _code(env, admin, plan_id="pro", duration_days=30)
        resp = env.state.client.post(
            "/api/v1/billing/redeem", headers=_headers(user), json={"code": plaintext}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["plan_id"] == "pro"

        subscriptions = asyncio.run(_active_subscriptions(env.state.factory, user.id))
        assert len(subscriptions) == 1
        assert subscriptions[0].plan_id == "pro"


async def _all_codes(factory) -> list[RedemptionCode]:
    from sqlalchemy import select

    async with factory() as session:
        return list((await session.scalars(select(RedemptionCode))).all())


async def _active_subscriptions(factory, user_id: uuid.UUID) -> list[Any]:
    from sqlalchemy import select

    from app.db.models.billing import Subscription

    async with factory() as session:
        return list(
            (
                await session.scalars(
                    select(Subscription).where(
                        Subscription.user_id == user_id, Subscription.status == "active"
                    )
                )
            ).all()
        )


def test_generation_rejects_out_of_range_count(env) -> None:
    admin = _user(env, "rc-admin13", role="admin")
    resp = _generate(env, admin, count=0)
    assert resp.status_code == 422

    expired_admin = _user(env, "rc-admin14", role="admin")
    resp = _generate(env, expired_admin, count=101)
    assert resp.status_code == 422


def test_unauthenticated_list_rejected(env) -> None:
    resp = env.state.client.get("/api/v1/billing/redemption-codes")
    assert resp.status_code == 401
