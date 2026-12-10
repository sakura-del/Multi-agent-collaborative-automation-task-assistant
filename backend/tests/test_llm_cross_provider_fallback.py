"""跨厂商降级链（Issue #165）：SiliconFlow 作为 deepseek 平台网关的异构备用通道。

## 背景（2026-12-10 生产实测）

生产 ``LLM__FALLBACK_CHAIN`` 与主模型是同一个 ``provider/model``
（``deepseek/deepseek-v4.1-flash``），主模型不可达时"降级"仍打同一个网关，
等于没有兜底。Issue #165 要求链上有**实测可用的异构第二厂商**模型。

## 本文件锁住的两件事

1. ``LLMConfig`` 支持 ``siliconflow_api_key`` / ``siliconflow_base_url``，
   且 ``LLMManager._apply_config`` 会把它们读进实例缓存（此前只读
   openai/glm/qwen/deepseek 四家，siliconflow 实例会拿不到 key/base_url）；
2. 主模型抛可重试错误（429/5xx/超时）后，``chat()`` 确实走到了
   SiliconFlow 实例，并使用 LLM 配置里的 key/base_url（不会退化成
   OpenAI 默认地址或空 key）。
"""

from __future__ import annotations

from typing import Any

import pytest

from app.core.config import LLMConfig, LLMFallbackItem
from app.core.exceptions import LLMException
from app.llm import factory
from app.llm.factory import LLMManager
from app.llm.models import LLMResponse


class _RetryableFailure(Exception):
    """模拟 openai SDK 的 429（带 status_code，可重试 → 应触发降级）。"""

    def __init__(self, status_code: int = 429) -> None:
        super().__init__(f"upstream error {status_code}")
        self.status_code = status_code


class _StubLLM:
    """按 provider 记录创建参数；deepseek 失败、siliconflow 成功。"""

    def __init__(self, provider: str, model: str, **kwargs: Any) -> None:
        self.provider = provider
        self.model = model
        self.kwargs = kwargs
        self.calls = 0

    async def chat(self, messages: Any, **kwargs: Any) -> LLMResponse:
        self.calls += 1
        if self.provider == "deepseek":
            raise _RetryableFailure(429)
        return LLMResponse(content="fallback-ok", model=self.model)


def _cross_provider_config() -> LLMConfig:
    return LLMConfig(
        default_provider="deepseek",
        default_model="deepseek-v4.1-flash",
        deepseek_api_key="oc_sk-platform",
        deepseek_base_url="https://opencode.ai/inference/go/openai/v1",
        siliconflow_api_key="sf-test-key",
        siliconflow_base_url="https://api.siliconflow.cn/v1",
        fallback_chain=[
            LLMFallbackItem(provider="siliconflow", model="Qwen/Qwen2.5-72B-Instruct"),
            LLMFallbackItem(provider="siliconflow", model="deepseek-ai/DeepSeek-V3"),
        ],
    )


class _AlwaysFailingLLM:
    """所有候选都失败：模拟平台网关整体不可用（5xx）。"""

    def __init__(self, provider: str, model: str, **kwargs: Any) -> None:
        self.provider = provider
        self.model = model

    async def chat(self, messages: Any, **kwargs: Any) -> LLMResponse:
        raise _RetryableFailure(503)


def test_apply_config_reads_siliconflow_credentials() -> None:
    """LLMManager 必须读取 SiliconFlow 的 key/base_url（不只是四家老厂商）。"""
    manager = LLMManager(_cross_provider_config())

    assert manager._api_keys["siliconflow"] == "sf-test-key"
    assert manager._base_urls["siliconflow"] == "https://api.siliconflow.cn/v1"
    assert ("siliconflow", "Qwen/Qwen2.5-72B-Instruct") in manager._fallback_chain
    # 与主模型完全相同的"伪降级项"应被剔除（它降级也还是打同一个网关）
    assert ("deepseek", "deepseek-v4.1-flash") not in manager._fallback_chain


def test_fallback_instance_uses_siliconflow_endpoint() -> None:
    """降级链里的 siliconflow 实例必须带上配置中的 key/base_url。"""
    manager = LLMManager(_cross_provider_config())

    llm = manager._get_or_create("siliconflow", "Qwen/Qwen2.5-72B-Instruct")

    assert llm.base_url == "https://api.siliconflow.cn/v1"
    assert llm.api_key == "sf-test-key"


async def test_chat_falls_back_to_siliconflow_on_retryable_error(
    monkeypatch: Any,
) -> None:
    """主模型 429 → chat() 应真实走到 SiliconFlow 实例并返回其结果。"""
    manager = LLMManager(_cross_provider_config())
    created: list[_StubLLM] = []

    def fake_create_llm(provider: str, model: str, **kwargs: Any) -> _StubLLM:
        stub = _StubLLM(provider, model, **kwargs)
        created.append(stub)
        return stub

    monkeypatch.setattr(factory, "create_llm", fake_create_llm)

    response = await manager.chat([{"role": "user", "content": "hi"}])

    assert response.content == "fallback-ok"
    assert [stub.provider for stub in created] == ["deepseek", "siliconflow"]
    fallback = created[1]
    assert fallback.model == "Qwen/Qwen2.5-72B-Instruct"
    assert fallback.kwargs["api_key"] == "sf-test-key"
    assert fallback.kwargs["base_url"] == "https://api.siliconflow.cn/v1"


async def test_all_candidates_fail_returns_explicit_llm_error(
    monkeypatch: Any,
) -> None:
    """验收②：所有候选都失败时必须抛 ``LLM_ERROR``（502），而不是未捕获 500。

    前端据此展示可行动文案（重试 / 切换 BYOK），而不是「服务暂时不可用」。
    """
    manager = LLMManager(_cross_provider_config())

    def fake_create_llm(provider: str, model: str, **kwargs: Any) -> _AlwaysFailingLLM:
        return _AlwaysFailingLLM(provider, model, **kwargs)

    monkeypatch.setattr(factory, "create_llm", fake_create_llm)

    with pytest.raises(LLMException) as exc_info:
        await manager.chat([{"role": "user", "content": "hi"}])

    exc = exc_info.value
    assert exc.status_code == 502
    assert exc.error_code == "LLM_ERROR"
    # details 带候选列表与最后错误，便于生产排障
    assert "candidates" in exc.details
