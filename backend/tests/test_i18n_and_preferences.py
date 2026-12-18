"""双语国际化、用户 preferred_locale 迁移与双语邮件/对话 Prompt 测试。"""

from __future__ import annotations

import pathlib

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

import app.db.models  # noqa: F401
from app.api.v1.endpoints import auth, auth_lifecycle, auth_unified
from app.core.i18n import (
    render_otp_email,
    render_refresh_notify_email,
    render_reset_email,
    render_verify_email,
    resolve_locale,
)
from app.core.security import create_access_token
from app.db.base import Base
from app.db.models.user import User
from app.db.session import get_db
from app.orchestration.services.conversation_stream import system_prompt_for_locale

BACKEND_DIR = pathlib.Path(__file__).resolve().parents[1]


class _FakeEmailSender:
    def __init__(self) -> None:
        self.sent: list[dict[str, str]] = []

    async def send(self, *, to: str, subject: str, body: str) -> bool:
        self.sent.append({"to": to, "subject": subject, "body": body})
        return True


def test_resolve_locale_and_bilingual_templates() -> None:
    """请求头 > 用户偏好 > 默认 zh-CN，英文链接自动带 /en 前缀。"""
    assert resolve_locale("en-US,en;q=0.9", "zh-CN") == "en"
    assert resolve_locale(None, "en") == "en"
    assert resolve_locale(None, None) == "zh-CN"

    subj_v, body_v = render_verify_email("https://veripaper.me", "tok1", 24, "en")
    assert "Verify your email" in subj_v
    assert "https://veripaper.me/en/verify-email?token=tok1" in body_v

    subj_r, body_r = render_reset_email("https://veripaper.me", "tok2", 24, "en")
    assert "Reset your password" in subj_r
    assert "https://veripaper.me/en/password-reset?token=tok2" in body_r

    subj_o, body_o = render_otp_email("https://veripaper.me", "123456", "mag1", "en")
    assert "sign-in code" in subj_o
    assert "123456" in body_o
    assert "https://veripaper.me/en/login?magic_token=mag1" in body_o

    subj_n, body_n = render_refresh_notify_email(
        base_url="https://veripaper.me",
        task_id="t1",
        task_title="RAG Survey",
        new_count=2,
        new_titles=["Paper A", "Paper B"],
        locale="en",
    )
    assert "2 new paper(s)" in subj_n
    assert "- Paper A" in body_n


def test_system_prompt_supports_english() -> None:
    """英文会话构建英文系统提示词与英文工具策略。"""
    prompt_plain = system_prompt_for_locale("en", use_tools=False)
    assert "academic English" in prompt_plain
    assert "VeriPaper" in prompt_plain

    prompt_tools = system_prompt_for_locale("en", use_tools=True)
    assert "Read-only tools run immediately" in prompt_tools


def test_alembic_single_head_and_user_preferred_locale_column() -> None:
    """Alembic 必须保持单 head，且 user 表包含 preferred_locale 列。"""
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    script = ScriptDirectory.from_config(cfg)
    assert script.get_heads() == ["b5e9a3d1f4c2"]

    sync_engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(sync_engine)
    cols = {col["name"] for col in inspect(sync_engine).get_columns("user")}
    assert "preferred_locale" in cols


@pytest.mark.asyncio
async def test_patch_me_preferences_and_accept_language_otp(tmp_path: pathlib.Path) -> None:
    """PATCH /auth/me/preferences 可持久化 preferred_locale，且 OTP 按 Accept-Language 发英文邮件。"""
    db_file = tmp_path / "i18n_test.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        user = User(
            username="i18n_user",
            email="i18n@example.com",
            password_hash="hash",
            role="user",
            is_active=True,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        user_id = user.id

    async def override_db() -> AsyncSession:  # type: ignore[misc]
        async with session_factory() as session:
            yield session

    fake_sender = _FakeEmailSender()

    app = FastAPI()
    app.include_router(auth.router, prefix="/api/v1")
    app.include_router(auth_lifecycle.router, prefix="/api/v1")
    app.include_router(auth_unified.router, prefix="/api/v1")
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[auth_lifecycle.get_email_sender] = lambda: fake_sender

    token = create_access_token(user_id, role="user")
    headers = {"Authorization": f"Bearer {token}"}

    with TestClient(app) as client:
        resp_get = client.get("/api/v1/auth/me", headers=headers)
        assert resp_get.status_code == 200
        assert resp_get.json()["preferred_locale"] == "zh-CN"

        resp_patch = client.patch(
            "/api/v1/auth/me/preferences",
            json={"preferred_locale": "en"},
            headers=headers,
        )
        assert resp_patch.status_code == 200
        assert resp_patch.json()["preferred_locale"] == "en"

        resp_otp = client.post(
            "/api/v1/auth/email-otp/request",
            json={"email": "overseas@example.edu"},
            headers={"Accept-Language": "en-US"},
        )
        assert resp_otp.status_code == 200
        assert "inbox" in resp_otp.json()["message"]
        assert len(fake_sender.sent) == 1
        assert "sign-in code" in fake_sender.sent[0]["subject"]
        assert "/en/login?magic_token=" in fake_sender.sent[0]["body"]

    await engine.dispose()
