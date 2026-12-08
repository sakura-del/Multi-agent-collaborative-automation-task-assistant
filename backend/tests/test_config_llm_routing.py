"""Issue #112：平台模型路由启动期 Fail-Fast 校验。

覆盖三类问题：
1. 生产/预发「只显式覆盖 model、没覆盖 provider」的半配置（事故根因形态）；
2. `default_provider=deepseek` 搭配 Qwen/GPT/Claude 模型名的静态错配；
3. 生产/预发所选 provider 缺少 API Key 或仍是占位符。

以及 `platform_llm_status()` 按 provider 取 key 的行为。
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.core.config import (
    LLMConfig,
    is_placeholder_credential,
)
from app.llm.health import platform_llm_status

VALID_PAIR = {"default_provider": "deepseek", "default_model": "deepseek-v4.1-flash"}


def _config(**overrides: object) -> LLMConfig:
    values = dict(VALID_PAIR)
    values.update(overrides)
    return LLMConfig(**values)


def test_valid_deepseek_pair_passes() -> None:
    cfg = _config()
    assert cfg.default_provider == "deepseek"
    assert cfg.default_model == "deepseek-v4.1-flash"


def test_deepseek_with_qwen_model_rejected() -> None:
    with pytest.raises(ValidationError, match="平台模型路由错配"):
        _config(default_model="qwen3.8-27b-uncensored-fp8")


def test_deepseek_with_gpt_model_rejected() -> None:
    with pytest.raises(ValidationError, match="平台模型路由错配"):
        _config(default_model="gpt-6-luna")


def test_historical_gateway_combo_not_rejected() -> None:
    """历史网关场景（provider=openai + qwen 模型）不应被误伤（既有测试依赖）。"""
    cfg = _config(default_provider="openai", default_model="qwen2.5-72b-instruct")
    assert cfg.default_provider == "openai"


def test_explicit_model_without_provider_fails_in_production(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("LLM__DEFAULT_MODEL", "deepseek-v4.1-flash")
    monkeypatch.delenv("LLM__DEFAULT_PROVIDER", raising=False)
    monkeypatch.setattr("app.core.config.ENV_FILE", tmp_path / ".env")
    with pytest.raises(ValidationError, match="平台模型路由配置不完整"):
        _config()


def test_explicit_pair_passes_in_production(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("LLM__DEFAULT_PROVIDER", "deepseek")
    monkeypatch.setenv("LLM__DEFAULT_MODEL", "deepseek-v4.1-flash")
    monkeypatch.setenv("LLM__DEEPSEEK_API_KEY", "oc_sk_real_key")
    monkeypatch.setattr("app.core.config.ENV_FILE", tmp_path / ".env")
    cfg = _config(deepseek_api_key="oc_sk_real_key")
    assert cfg.credential_for("deepseek") == "oc_sk_real_key"


def test_production_requires_provider_key(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("LLM__DEFAULT_MODEL", raising=False)
    monkeypatch.delenv("LLM__DEFAULT_PROVIDER", raising=False)
    monkeypatch.setattr("app.core.config.ENV_FILE", tmp_path / ".env")
    with pytest.raises(ValidationError, match="平台模型路由缺少凭据"):
        _config()


def test_production_rejects_placeholder_key(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("LLM__DEFAULT_MODEL", raising=False)
    monkeypatch.delenv("LLM__DEFAULT_PROVIDER", raising=False)
    monkeypatch.setattr("app.core.config.ENV_FILE", tmp_path / ".env")
    with pytest.raises(ValidationError, match="平台模型路由缺少凭据"):
        _config(deepseek_api_key="your-deepseek-key")


def test_test_env_is_lenient(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    """测试/开发环境允许历史半覆盖配置（本地 .env 现实如此）。"""
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LLM__DEFAULT_MODEL", "qwen3.8-27b-uncensored-fp8")
    monkeypatch.delenv("LLM__DEFAULT_PROVIDER", raising=False)
    monkeypatch.setattr("app.core.config.ENV_FILE", tmp_path / ".env")
    cfg = _config()  # 显式 kwargs 是合法 deepseek 组合，不应因 .env 半配置失败
    assert cfg.default_provider == "deepseek"


def test_credential_for_mapping() -> None:
    cfg = _config(
        openai_api_key="sk-openai",
        deepseek_api_key="oc_sk_deepseek",
    )
    assert cfg.credential_for("openai") == "sk-openai"
    assert cfg.credential_for("deepseek") == "oc_sk_deepseek"
    assert cfg.credential_for("unknown-provider") is None


def test_placeholder_detection() -> None:
    assert is_placeholder_credential("") is True
    assert is_placeholder_credential("   ") is True
    assert is_placeholder_credential("your-deepseek-key") is True
    assert is_placeholder_credential("<your-key>") is True
    assert is_placeholder_credential("changeme") is True
    assert is_placeholder_credential("oc_sk_real_key") is False


def test_platform_status_uses_active_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.config import settings

    monkeypatch.setattr(settings.llm, "default_provider", "deepseek")
    monkeypatch.setattr(settings.llm, "deepseek_api_key", "oc_sk_real_key")
    monkeypatch.setattr(settings.llm, "openai_api_key", "your-openai-key")
    assert platform_llm_status() == "ok"

    monkeypatch.setattr(settings.llm, "deepseek_api_key", "your-deepseek-key")
    assert platform_llm_status() == "placeholder_credentials"

    monkeypatch.setattr(settings.llm, "deepseek_api_key", "")
    assert platform_llm_status() == "missing_credentials"
