"""知识库异步上传：生产默认的「先落库、后台索引」路径。

`KNOWLEDGE__ASYNC_INDEXING` 在测试里默认关闭（同步处理，见 conftest），这个文件
单独打开它，用文件型 SQLite 给后台任务一个能独立连接的库，验证：

1. 上传请求立即返回 201 且 `index_status="indexing"`（不再把解析/embedding 放在
   请求内，避免 Cloudflare 边缘 100s 超时）；
2. 后台任务完成后 `GET /documents/{id}` 变成 `ready`、有分块；
3. 客户端可以按接口轮询拿到最终状态。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core import config as config_module
from app.db.base import Base
from app.db.session import get_db
from app.knowledge.api import endpoints as knowledge_endpoints
from app.main import app


@pytest.fixture
def async_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    """文件型 SQLite + 后台索引开启：后台任务与请求连接同一个库文件。"""
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'async-upload.db'}")
    session_factory = async_sessionmaker(engine, expire_on_commit=False)

    async def _create_schema() -> None:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    asyncio.run(_create_schema())

    async def override_get_db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as session:
            yield session

    monkeypatch.setattr(config_module.settings.knowledge, "async_indexing", True)
    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[knowledge_endpoints.get_background_session_factory] = (
        lambda: session_factory
    )
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()
        asyncio.run(engine.dispose())


def _register_and_login(client: TestClient, username: str) -> str:
    resp = client.post(
        "/api/v1/auth/register",
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": "password123",
        },
    )
    assert resp.status_code in (200, 201), resp.text
    resp = client.post(
        "/api/v1/auth/login",
        json={"account": username, "password": "password123"},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _upload(client: TestClient, token: str, content: bytes, title: str) -> Any:
    return client.post(
        "/api/v1/knowledge/documents",
        files={"file": ("paper.txt", content, "text/plain")},
        data={"title": title},
        headers=_auth(token),
    )


def _text_document() -> bytes:
    return ("RAG 检索增强生成通过向量检索与重排提升 LLM 回答质量。" * 20).encode()


class TestAsyncUpload:
    """上传立即返回 indexing，后台完成后再 ready。"""

    def test_upload_returns_indexing_then_background_ready(self, async_client: TestClient) -> None:
        token = _register_and_login(async_client, "asyncuploader")

        resp = _upload(async_client, token, _text_document(), "异步论文")

        assert resp.status_code == 201, resp.text
        body = resp.json()
        # 响应在后台任务开始前序列化：消费者看到的是「已接收、正在索引」
        assert body["index_status"] == "indexing"
        assert body["chunk_count"] == 0
        assert body["id"]

        # TestClient 会等后台任务跑完再返回响应；轮询接口应看到最终状态
        detail = async_client.get(f"/api/v1/knowledge/documents/{body['id']}", headers=_auth(token))
        assert detail.status_code == 200
        detail_body = detail.json()
        assert detail_body["index_status"] == "ready"
        assert detail_body["chunk_count"] > 0

    def test_uploaded_document_is_listed_after_background_indexing(
        self, async_client: TestClient
    ) -> None:
        token = _register_and_login(async_client, "asyncsearch")
        resp = _upload(async_client, token, _text_document(), "可检索论文")
        assert resp.status_code == 201, resp.text
        doc_id = resp.json()["id"]

        listed = async_client.get("/api/v1/knowledge/documents", headers=_auth(token))
        assert listed.status_code == 200
        assert any(doc["id"] == doc_id for doc in listed.json()["documents"])

    def test_same_title_upload_reuses_existing_document(self, async_client: TestClient) -> None:
        """网络中断重试可能重复上传同一文件：窗口内同名文档应复用而不是重复落库。"""
        token = _register_and_login(async_client, "dupeuploader")

        first = _upload(async_client, token, _text_document(), "重复上传论文")
        assert first.status_code == 201, first.text
        second = _upload(async_client, token, _text_document(), "重复上传论文")
        assert second.status_code == 201, second.text
        assert second.json()["id"] == first.json()["id"]

        listed = async_client.get("/api/v1/knowledge/documents", headers=_auth(token))
        titles = [doc["title"] for doc in listed.json()["documents"]]
        assert titles.count("重复上传论文") == 1
