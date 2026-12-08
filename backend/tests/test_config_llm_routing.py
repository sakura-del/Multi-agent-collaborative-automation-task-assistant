"""Issue #112：平台模型路由启动期 Fail-Fast 校验。

覆盖：
1. 静态错配：`deepseek` provider 搭配 Qwen/GPT/Claude 模型名 → 拒绝；
2. 生产/预发「只显式覆盖 model、没覆盖 provider」的半配置 → 拒绝（事故根因形态）；
3. 生产/预发所选 provider 缺少 API Key 或仍是占位符 → 拒绝；
4. 回归：`LLMConfig()` 以空参数构造（`Settings` 类字段默认值）不得因环境而抛错
   —— 生产 alembic 迁移进程曾因严格校验放在 `LLMConfig` 上而在 import 阶段崩溃；
5. `platform_llm_status()` 按当前 provider 取 key 的行为。
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.core.config import (
    LLMConfig,
    Settings,
    is_placeholder_credential,
    validate_platform_llm_routing,
)
from app.llm.health import platform_llm_status

VALID_PAIR = {"default_provider": "deepseek", "default_model": "deepseek-v4.1-flash"}


def _config(**overrides: object) -> LLMConfig:
    values = dict(VALID_PAIR)
    values.update(overrides)
    return LLMConfig(**values)


def _clear_llm_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """清掉宿主环境可能残留的 LLM 路由变量，保证用例互不影响。"""
    for key in (
        "APP_ENV",
        "APP__ENV",
        "LLM__DEFAULT_PROVIDER",
        "LLM__DEFAULT_MODEL",
        "LLM__DEEPSEEK_API_KEY",
        "LLM__OPENAI_API_KEY",
    ):
        monkeypatch.delenv(key, raising=False)


def _settings(monkeypatch: pytest.MonkeyPatch, tmp_path, **env: str) -> Settings:
    """构造合并了环境变量的 `Settings`（模拟容器启动时的最终配置）。"""
    _clear_llm_env(monkeypatch)
    monkeypatch.setattr("app.core.config.ENV_FILE", tmp_path / ".env")
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return Settings()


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


def test_bare_llm_config_construction_is_safe_in_production(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    """回归：`Settings` 类字段默认值 `LLMConfig()` 在 import 阶段不得抛错。

    生产 alembic 迁移进程在 `class Settings` 定义时就会构造一次裸 `LLMConfig()`，
    若严格校验放在 `LLMConfig` 上，容器会直接启动失败（Issue #112 部署实测）。
    """
    _clear_llm_env(monkeypatch)
    monkeypatch.setenv("APP__ENV", "production")
    monkeypatch.setenv("LLM__DEFAULT_MODEL", "deepseek-v4.1-flash")
    monkeypatch.setattr("app.core.config.ENV_FILE", tmp_path / ".env")

    cfg = LLMConfig()  # 不得抛错
    assert cfg.default_provider == "openai"


def test_settings_construction_is_safe_in_production(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    """回归：生产环境半覆盖配置在 `Settings()` 构造期不得抛错。

    严格校验放在应用启动路径（`validate_platform_llm_routing`）而不是
    `Settings` 的 model_validator，否则 alembic/任何 import settings 的
    进程都会在启动前崩溃（Issue #112 部署事故形态）。
    """
    settings = _settings(
        monkeypatch,
        tmp_path,
        APP__ENV="production",
        LLM__DEFAULT_MODEL="deepseek-v4.1-flash",
        LLM__DEEPSEEK_API_KEY="oc_sk_real_key",
    )
    assert settings.app.env == "production"
    assert settings.llm.default_provider == "deepseek"  # 来自 config/default.yaml


def test_explicit_model_without_provider_fails_in_production(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    settings = _settings(
        monkeypatch,
        tmp_path,
        APP__ENV="production",
        LLM__DEFAULT_MODEL="deepseek-v4.1-flash",
        LLM__DEEPSEEK_API_KEY="oc_sk_real_key",
    )
    with pytest.raises(ValueError, match="平台模型路由配置不完整"):
        validate_platform_llm_routing(settings)


def test_explicit_pair_passes_in_production(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    settings = _settings(
        monkeypatch,
        tmp_path,
        APP__ENV="production",
        LLM__DEFAULT_PROVIDER="deepseek",
        LLM__DEFAULT_MODEL="deepseek-v4.1-flash",
        LLM__DEEPSEEK_API_KEY="oc_sk_real_key",
    )
    validate_platform_llm_routing(settings)  # 不抛错
    assert settings.llm.default_provider == "deepseek"
    assert settings.llm.default_model == "deepseek-v4.1-flash"
    assert settings.llm.credential_for("deepseek") == "oc_sk_real_key"


def test_production_requires_provider_key(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    settings = _settings(
        monkeypatch,
        tmp_path,
        APP__ENV="production",
        LLM__DEFAULT_PROVIDER="deepseek",
        LLM__DEFAULT_MODEL="deepseek-v4.1-flash",
        LLM__DEEPSEEK_API_KEY="",
    )
    with pytest.raises(ValueError, match="平台模型路由缺少凭据"):
        validate_platform_llm_routing(settings)


def test_production_rejects_placeholder_key(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    settings = _settings(
        monkeypatch,
        tmp_path,
        APP__ENV="production",
        LLM__DEFAULT_PROVIDER="deepseek",
        LLM__DEFAULT_MODEL="deepseek-v4.1-flash",
        LLM__DEEPSEEK_API_KEY="your-deepseek-key",
    )
    with pytest.raises(ValueError, match="平台模型路由缺少凭据"):
        validate_platform_llm_routing(settings)


def test_test_env_is_lenient(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    """测试/开发环境允许历史半覆盖配置（本地 `.env` 现实如此）。"""
    settings = _settings(
        monkeypatch,
        tmp_path,
        APP__ENV="test",
        LLM__DEFAULT_MODEL="workbuddy-ai/deepseek-v4.1-flash",
    )
    validate_platform_llm_routing(settings)  # 不抛错
    assert settings.llm.default_provider == "deepseek"  # 来自 config/default.yaml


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
