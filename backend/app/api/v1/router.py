"""API v1 路由聚合。

所有 v1 版本端点在此挂载到统一前缀 `/api/v1`。
新增业务模块时，按 `include_router` 方式扩展。
"""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1.endpoints import (
    account,
    admin_byok,
    admin_console,
    agent_tools,
    api_keys,
    auth,
    auth_lifecycle,
    auth_unified,
    billing,
    citation_styles,
    conversations,
    data_source_credentials,
    extractions,
    growth,
    health,
    intent,
    llm_credentials,
    llm_routing,
    manuscript_review,
    monitoring,
    observability,
    reference_library,
    references,
    screening,
    search,
    share,
    task_ws,
    tasks,
    templates,
    workspaces,
    ws,
)
from app.api.v1.endpoints import (
    # 别名导入：`annotations` 与 `from __future__ import annotations` 的
    # `__future__._Feature` 同名，直接 import 会让 mypy 把该名字推断成
    # `_Feature`（`"_Feature" has no attribute "router"`）。
    annotations as annotation_endpoints,
)
from app.knowledge.api.endpoints import router as knowledge_router

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(auth_lifecycle.router)
api_router.include_router(auth_unified.router)
# 账号设置（Issue #170）：自助注销（当前登录账号的永久删除）
api_router.include_router(account.router)
api_router.include_router(ws.router)
api_router.include_router(knowledge_router)
api_router.include_router(citation_styles.router)
api_router.include_router(templates.router)
api_router.include_router(agent_tools.router)
api_router.include_router(conversations.router)
api_router.include_router(intent.router)
api_router.include_router(search.router)
api_router.include_router(llm_routing.router)
api_router.include_router(references.router)
# 引用库（2026-10-26）：导入的 BibTeX/RIS 存下来，可作为任务文献源
api_router.include_router(reference_library.router)
api_router.include_router(screening.router)
# 草稿智能预审（Issue #87 主线 A）：无状态、上传即返回分级审稿报告
api_router.include_router(manuscript_review.router)
api_router.include_router(extractions.router)
api_router.include_router(tasks.router)
# 只读分享链接（Issue #172）：/tasks/{id}/share 管理 + 公开 /share/{token}
api_router.include_router(share.task_router)
api_router.include_router(share.router)
api_router.include_router(task_ws.router)
# 可观测性看板（Phase 2）：owner-scoped 的任务健康与成本概览
api_router.include_router(observability.router)
# 团队工作区 + 席位（Phase 2）
api_router.include_router(workspaces.router)
# 导师批注（Phase 2）：挂在 /tasks/{task_id}/annotations 下
api_router.include_router(annotation_endpoints.router)
# API Key 管理（Phase 2 开放 API）：**强制 JWT only**（Key 不能生成新 Key）
api_router.include_router(api_keys.router)
# 用户自带模型凭据（Issue #15 BYOK）：密钥加密存储，明文只进不出
api_router.include_router(llm_credentials.router)
# 用户自带文献数据源凭据（Issue #67 BYOK）：万方 Key 按用户加密存储，明文只进不出
api_router.include_router(data_source_credentials.router)
# 计费套餐（Phase 2 最后一项）：用量/套餐列表/手工开通
api_router.include_router(billing.router)
# 管理员看板（Issue #15 P2）：BYOK 渗透率，admin only、不走 API Key
api_router.include_router(admin_byok.router)
api_router.include_router(admin_console.router)
# 漏斗埋点与站内用户反馈（Issue #61 P2）
api_router.include_router(growth.router)
# 前后端异常聚合上报（Issue #168）：匿名可报，服务端统一脱敏
api_router.include_router(monitoring.router)
