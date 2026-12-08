"""Issue #112：部署后平台 LLM 轻量探针单测。

探针只打主模型（不走降级链），失败必须以退出码 1 + 明确文案暴露。
"""

from __future__ import annotations

import asyncio

import pytest

from app.tools.smoke import llm_probe


class _FakeResponse:
    def __init__(self, content: str) -> None:
        self.content = content


class _FakeClient:
    def __init__(self, *, error: Exception | None = None) -> None:
        self.calls: list[dict[str, object]] = []
        self._error = error

    async def chat(
        self,
        messages: list[dict[str, str]],
        *,
        tools: object = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
        **kwargs: object,
    ) -> _FakeResponse:
        self.calls.append(
            {"messages": messages, "max_tokens": max_tokens, "temperature": temperature}
        )
        if self._error is not None:
            raise self._error
        return _FakeResponse("ok")


class _FakeManager:
    def __init__(self, client: _FakeClient) -> None:
        self._client = client

    def get_primary(self) -> _FakeClient:
        return self._client


def _patch_manager(monkeypatch: pytest.MonkeyPatch, client: _FakeClient) -> None:
    monkeypatch.setattr(llm_probe, "LLMManager", lambda _cfg: _FakeManager(client))


def test_probe_uses_primary_with_minimal_tokens(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _FakeClient()
    _patch_manager(monkeypatch, client)

    output = asyncio.run(llm_probe.probe_platform_llm())

    assert output == "ok"
    assert client.calls[0]["max_tokens"] == 1


def test_main_returns_1_on_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    client = _FakeClient(error=RuntimeError("400 Model isn't included in OpenCode Go"))
    _patch_manager(monkeypatch, client)

    assert llm_probe.main() == 1
    captured = capsys.readouterr()
    assert "SMOKE FAILED: 平台默认 LLM 路由异常" in captured.err
    assert "400 Model isn't included" in captured.err


def test_main_returns_0_on_success(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    client = _FakeClient()
    _patch_manager(monkeypatch, client)

    assert llm_probe.main() == 0
    captured = capsys.readouterr()
    assert "SMOKE OK: platform llm reachable" in captured.out
