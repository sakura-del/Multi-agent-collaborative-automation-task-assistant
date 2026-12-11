"""限流覆盖补全 + 按用户配额扣减（Phase 1 P1-D 收尾）。

对应计划 `2026-10-20-00-phase1-foundation-plan.md` 的「遗留：未覆盖全部写接口；
token 配额未在执行期扣减」。

## 本文件锁定的两件事

### 1. 限流覆盖**全部写接口**

此前只覆盖 9 条路由（登录/注册/建任务/上传/搜索/校验/导入），遗漏了：
模板上传与渲染、样式上传与删除、文档删除、任务规划确认与控制、
邮箱验证/密码重置的 confirm 端点、WS ticket。

遗漏的后果是真实存在的：这些端点同样是**写操作或外部调用**，
不设限就意味着可以被单个客户端无限刷（上传/渲染尤其昂贵）。

### 2. 配额在**任务提交时**扣减

`QuotaService.check_and_consume` 此前只实现了服务能力、**没有任何调用点**——
即 `quota.daily_token_limit` 配置形同虚设，成本失控。

扣减时机的选择：任务提交（`POST /tasks`）是**唯一能事前拒绝**的位置；
执行期扣减只能事后发现（任务已跑完、钱已花）。因此：
- 提交时按**预估 token** 扣减（超限 → 429，任务不创建）；
- 执行完成后按**实际用量**补扣/退还（差额校正）。
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.rate_limit_middleware import _ROUTE_RULES, route_rule_label


class TestAllWriteEndpointsAreCovered:
    """所有写操作端点都必须有对应限流规则。"""

    @pytest.mark.parametrize(
        ("method", "path", "expected_label"),
        [
            # 认证
            ("POST", "/api/v1/auth/login", "auth_login"),
            ("POST", "/api/v1/auth/register", "auth_register"),
            # 验证码发送走独立桶：注册/重置共用 5 次/小时/IP，在共享出口会被正常用户撞到
            ("POST", "/api/v1/auth/email-otp/request", "auth_otp_request"),
            ("POST", "/api/v1/auth/email-otp/verify", "auth_login"),
            ("POST", "/api/v1/auth/oauth/exchange", "auth_login"),
            ("POST", "/api/v1/auth/password-reset/request", "auth_register"),
            ("POST", "/api/v1/auth/password-reset/confirm", "auth_register"),
            ("POST", "/api/v1/auth/verify-email/request", "auth_register"),
            ("POST", "/api/v1/auth/verify-email/confirm", "auth_register"),
            # 任务
            ("POST", "/api/v1/tasks", "task_create"),
            ("POST", "/api/v1/tasks/abc/plan/approve", "task_control"),
            ("POST", "/api/v1/tasks/abc/control", "task_control"),
            ("POST", "/api/v1/tasks/ws-ticket", "task_control"),
            # 知识库
            ("POST", "/api/v1/knowledge/documents", "upload"),
            ("DELETE", "/api/v1/knowledge/documents/doc-1", "upload"),
            ("POST", "/api/v1/knowledge/search", "search"),
            # 引用样式
            ("POST", "/api/v1/citation-styles", "verify"),
            ("DELETE", "/api/v1/citation-styles/my-style", "verify"),
            # 模板
            ("POST", "/api/v1/templates", "template_write"),
            ("DELETE", "/api/v1/templates/tpl-1", "template_write"),
            ("POST", "/api/v1/templates/tpl-1/render", "template_render"),
            # 参考文献导入
            ("POST", "/api/v1/references/import", "verify"),
            # 用户自带模型：创建与「测试连接」都会外呼厂商
            ("POST", "/api/v1/llm-credentials", "verify"),
            ("POST", "/api/v1/llm-credentials/probe", "verify"),
            ("POST", "/api/v1/llm-credentials/abc/test", "verify"),
            # 漏斗埋点与站内反馈
            ("POST", "/api/v1/analytics/events", "analytics"),
            ("POST", "/api/v1/feedback", "feedback"),
            # 兑换码核销（Issue #167）：独立桶，防暴力枚举卡密
            ("POST", "/api/v1/billing/redeem", "billing_redeem"),
            # 前端异常上报（Issue #168）：匿名可写端点，异常风暴必须限流
            ("POST", "/api/v1/telemetry/errors", "monitoring_report"),
            # 账号注销（Issue #170）：不可逆级联删除，独立从严
            ("DELETE", "/api/v1/account", "account_delete"),
            # 任务分享（Issue #172）：公开读端点无鉴权，防 token 枚举；吊销独立桶
            ("GET", "/api/v1/share/sometoken", "share_view"),
            ("DELETE", "/api/v1/tasks/abc/share", "share_link"),
            # 创建分享链接与任务控制共用高频交互桶（同为 /tasks/ 前缀写操作）
            ("POST", "/api/v1/tasks/abc/share", "task_control"),
        ],
    )
    def test_write_endpoint_has_rule(self, method: str, path: str, expected_label: str) -> None:
        assert (
            route_rule_label(method, path) == expected_label
        ), f"{method} {path} 未被限流覆盖（期望 {expected_label}）"

    def test_every_rule_label_exists_in_config(self) -> None:
        """规则标签必须在 `RateLimitRules` 里有对应字段（否则运行期 AttributeError）。"""
        from app.core.config import RateLimitRules

        fields = set(RateLimitRules.model_fields)
        labels = {label for label, _, _ in _ROUTE_RULES}
        missing = labels - fields
        assert not missing, f"限流规则标签在配置里不存在：{sorted(missing)}"

    def test_read_endpoints_are_not_rate_limited(self) -> None:
        """读接口不参与限流（避免误伤轮询）。"""
        assert route_rule_label("GET", "/api/v1/tasks") is None
        assert route_rule_label("GET", "/api/v1/templates") is None
        assert route_rule_label("GET", "/api/v1/knowledge/documents") is None


class TestOtpRequestBucket:
    """验证码发送必须有独立、更宽松的 IP 桶（2026-11-23 用户决定）。

    原先把 `email-otp/request` 挂在 `auth_register`（5 次/小时/IP）上，与注册、
    密码重置、邮箱验证共用：校园/公司共享出口下，几个人正常登录就能把整栋楼的
    配额耗光（本仓库 E2E 自己就撞过两次）。放宽 IP 维度不等于放弃防护——
    单邮箱 60 秒冷却、单码 5 次尝试、600 秒过期仍逐条生效。
    """

    def test_otp_request_bucket_is_separate_and_looser(self) -> None:
        from app.core.config import RateLimitRules

        rules = RateLimitRules()
        assert rules.auth_otp_request.window_seconds == 3600
        assert rules.auth_otp_request.limit >= 30
        assert rules.auth_otp_request.limit > rules.auth_register.limit


class _FakeQuota:
    """配额替身：记录调用并可按预设抛超限。"""

    def __init__(self, *, error: Exception | None = None) -> None:
        self.error = error
        self.calls: list[tuple[Any, int]] = []

    async def check_and_consume(self, user_id: Any, *, tokens: int) -> None:
        self.calls.append((user_id, tokens))
        if self.error is not None:
            raise self.error


class _User:
    id = uuid.uuid4()
    username = "tester"
    email = "tester@example.com"
    is_active = True
    role = "user"


def _build_app(*, quota: _FakeQuota, submitted: list[str]) -> FastAPI:
    """构造只挂任务路由的最小应用，注入 fake 配额与 fake 执行器。"""
    from app.api.v1.endpoints import tasks as tasks_endpoint
    from app.core.exceptions import AppException

    class _FakeExecution:
        async def submit(self, user_id: Any, contract: Any) -> Any:
            submitted.append("created")
            # 响应模型要求 UUID（`TaskCreateOut.task_id`）
            return uuid.uuid4()

    async def _quota_dep() -> Any:
        return quota

    def _exec_dep() -> Any:
        return _FakeExecution()

    def _user_dep() -> Any:
        return _User()

    app = FastAPI()
    app.include_router(tasks_endpoint.router, prefix="/api/v1")
    app.dependency_overrides[tasks_endpoint.get_quota_service] = _quota_dep
    app.dependency_overrides[tasks_endpoint.get_task_execution] = _exec_dep
    # Phase 2 开放 API 后，任务端点走**双通道**鉴权依赖；
    # 只覆盖 `get_current_active_user` 不再生效（端点已不依赖它）。
    app.dependency_overrides[tasks_endpoint.get_current_user_or_api_key] = _user_dep

    # Phase 2 计费：建任务会先查篇数。本测试只关心 **token 配额**，
    # 所以注入一个「不限篇数」的 stub —— 否则免费档 1 篇/月会先触发，
    # 测不到 token 分支。
    class _UnlimitedPlanService:
        async def check_and_consume_review(self, user_id: Any, **_kwargs: Any) -> None:
            return None

        async def require_feature(self, user_id: Any, feature: str, **_kwargs: Any) -> None:
            return None

    app.state.plan_service = _UnlimitedPlanService()

    @app.exception_handler(AppException)
    async def _handle(_: Any, exc: AppException) -> Any:
        from fastapi.responses import JSONResponse

        headers: dict[str, str] = {}
        retry_after = getattr(exc, "retry_after", None)
        if retry_after is not None:
            headers["Retry-After"] = str(int(retry_after))
        return JSONResponse(
            status_code=exc.status_code,
            content={"error_code": exc.error_code, "message": exc.message},
            headers=headers or None,
        )

    return app


_PAYLOAD = {
    "topic": "测试主题内容",
    "keywords": ["测试关键词"],
    "citation_style": "gbt7714-2025-numeric",
}


class TestQuotaIsConsumedOnTaskSubmit:
    """任务提交时必须扣减配额（否则 `daily_token_limit` 形同虚设）。"""

    def test_quota_is_checked_before_creating_task(self) -> None:
        """配额检查发生在任务创建**之前**：超限时任务不得被创建。"""
        quota = _FakeQuota()
        submitted: list[str] = []
        app = _build_app(quota=quota, submitted=submitted)

        with TestClient(app) as client:
            response = client.post("/api/v1/tasks", json=_PAYLOAD)

        assert response.status_code == 201, response.text
        assert quota.calls, "任务提交未扣减配额"
        assert quota.calls[0][1] > 0, "扣减的 token 预估必须为正"
        assert submitted == ["created"]

    def test_quota_exceeded_returns_429_and_does_not_create_task(self) -> None:
        """超配额 → 429 且**任务不被创建**（不能先建后拒）。"""
        from app.core.quota import QuotaExceededError

        quota = _FakeQuota(error=QuotaExceededError(retry_after=120))
        submitted: list[str] = []
        app = _build_app(quota=quota, submitted=submitted)

        with TestClient(app) as client:
            response = client.post("/api/v1/tasks", json=_PAYLOAD)

        assert response.status_code == 429
        assert "retry-after" in {key.lower() for key in response.headers}
        assert submitted == [], "配额超限时任务不应被创建"


class TestQuotaConfigWiring:
    def test_quota_config_exists(self) -> None:
        """配置层必须暴露 quota 三个字段（供 `build_quota_service` 读取）。"""
        from app.core.config import get_settings

        settings = get_settings()
        assert settings.quota.enabled is True
        assert settings.quota.daily_token_limit >= -1
        assert settings.quota.window_seconds >= 1
        assert settings.quota.key_prefix

    def test_disabled_quota_returns_none(self) -> None:
        """`quota.enabled=false` 时返回 None（调用方据此跳过检查）。"""
        from app.api.v1.endpoints.tasks import build_quota_service
        from app.core.config import get_settings

        settings = get_settings()
        original = settings.quota.enabled
        settings.quota.enabled = False
        try:
            assert build_quota_service() is None
        finally:
            settings.quota.enabled = original

    def test_enabled_quota_builds_service_with_config_limits(self) -> None:
        """启用时按配置构造服务（限额来自配置，不是硬编码）。"""
        from app.api.v1.endpoints.tasks import build_quota_service
        from app.core.config import get_settings

        settings = get_settings()
        original = settings.quota.enabled
        settings.quota.enabled = True
        try:
            service = build_quota_service()
        finally:
            settings.quota.enabled = original

        assert service is not None
