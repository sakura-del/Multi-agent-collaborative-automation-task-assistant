"""ORM 模型聚合导出。

阶段0任务2：13 张核心表的 ORM 定义。
按业务聚合分文件，统一从此处导出，便于 Alembic 自动发现 metadata。

表清单：
  user.py:        USER
  task.py:        TASK / SUBTASK / TASK_DAG
  agent.py:       AGENT / AGENT_INTERACTION
  log.py:         EXECUTION_LOG / VALIDATION_RESULT / FAILURE_CASE
  feedback.py:    HUMAN_FEEDBACK
  knowledge.py:   KNOWLEDGE_DOC / DOC_CHUNK / VECTOR_INDEX
  citation_style.py: CITATION_STYLE（Issue #4 M2：用户自定义 CSL 样式）
  email_token.py: EMAIL_TOKEN（Phase 1 P1-C：邮箱验证/密码重置令牌）
  error_report.py: ERROR_REPORT（Issue #168：前后端异常聚合上报，脱敏后入库）
  user_template.py: USER_TEMPLATE（Phase 1 P1-A：用户上传的 Word 模板）
  screening.py:   SEARCH_LOG / SCREENING_RECORD / SCREENING_DECISION
                  （Phase 2：PRISMA 筛选工作台——检索日志/候选快照/追加式决策）
  workspace.py:   WORKSPACE / WORKSPACE_MEMBER / WORKSPACE_INVITE
                  （Phase 2：团队工作区 + 席位 + 邀请码）
  annotation.py:  TASK_ANNOTATION（Phase 2：导师批注，段落指纹锚点）
  api_key.py:     API_KEY（Phase 2：开放 API / MCP 凭证，只存哈希）
  llm_credential.py: LLM_CREDENTIAL（Issue #15：用户自带的模型密钥，加密存储）
  data_source_credential.py: DATA_SOURCE_CREDENTIAL
                  （Issue #67：用户自带的文献数据源密钥，加密存储；每用户每源一条）
  billing.py:     PLAN / SUBSCRIPTION / USAGE_COUNTER / REDEMPTION_CODE
                  （Phase 2：计费套餐——篇数为主、token 为辅；兑换码=Issue #167 自助升级）
  audit.py:       AUDIT_LOG（Issue #25：关键操作审计）
  routine.py:     TASK_ROUTINE / TASK_REFRESH
                  （Issue #27：定时重跑排期 + 每次增量刷新的运行记录）
  task_job.py:    TASK_JOB（Issue #172：持久任务队列行，Web 入队 / worker 消费）
  share.py:       TASK_SHARE_LINK（Issue #172：只读公开分享链接，只存 token 哈希）
  reference_library.py: REFERENCE_LIBRARY_ITEM
                  （2026-10-26：个人引用库——导入的 BibTeX/RIS 可存下来供任务使用）
  fulltext_cache.py: FULLTEXT_CACHE
                  （Issue #73 Phase A：OA 文献全局正文缓存，仅存 license 白名单内文献）
"""

from app.db.models.agent import Agent, AgentInteraction
from app.db.models.analytics import AnalyticsEvent, UserFeedback
from app.db.models.annotation import TaskAnnotation
from app.db.models.api_key import ApiKey
from app.db.models.audit import AuditLog
from app.db.models.billing import Plan, RedemptionCode, Subscription, UsageCounter
from app.db.models.citation_style import CitationStyle
from app.db.models.conversation import Conversation, Message
from app.db.models.data_source_credential import DataSourceCredential
from app.db.models.email_token import EmailToken
from app.db.models.error_report import ErrorReport
from app.db.models.extraction import ExtractionCell, ExtractionTable
from app.db.models.feedback import HumanFeedback
from app.db.models.fulltext_cache import FulltextCache
from app.db.models.knowledge import DocChunk, KnowledgeDoc, VectorIndex
from app.db.models.llm_credential import LLMCredential, LLMNodeRouting
from app.db.models.log import ExecutionLog, FailureCase, ValidationResult
from app.db.models.oauth_account import OAuthAccount
from app.db.models.reference_library import ReferenceLibraryItem
from app.db.models.revoked_token import RevokedRefreshToken
from app.db.models.routine import TaskRefresh, TaskRoutine
from app.db.models.screening import (
    ScreeningDecision,
    ScreeningRecord,
    SearchLog,
)
from app.db.models.share import TaskShareLink
from app.db.models.task import Subtask, Task, TaskDag
from app.db.models.task_draft import TaskDraft
from app.db.models.task_job import TaskJob
from app.db.models.user import User
from app.db.models.user_template import UserTemplate
from app.db.models.workspace import Workspace, WorkspaceInvite, WorkspaceMember

__all__ = [
    "Agent",
    "AgentInteraction",
    "AnalyticsEvent",
    "ApiKey",
    "AuditLog",
    "CitationStyle",
    "Conversation",
    "DataSourceCredential",
    "DocChunk",
    "EmailToken",
    "ErrorReport",
    "ExecutionLog",
    "ExtractionCell",
    "ExtractionTable",
    "FailureCase",
    "FulltextCache",
    "HumanFeedback",
    "KnowledgeDoc",
    "LLMCredential",
    "LLMNodeRouting",
    "Message",
    "OAuthAccount",
    "Plan",
    "RedemptionCode",
    "ReferenceLibraryItem",
    "RevokedRefreshToken",
    "ScreeningDecision",
    "ScreeningRecord",
    "SearchLog",
    "Subscription",
    "Subtask",
    "Task",
    "TaskAnnotation",
    "TaskDag",
    "TaskDraft",
    "TaskJob",
    "TaskRefresh",
    "TaskRoutine",
    "TaskShareLink",
    "UsageCounter",
    "User",
    "UserFeedback",
    "UserTemplate",
    "ValidationResult",
    "VectorIndex",
    "Workspace",
    "WorkspaceInvite",
    "WorkspaceMember",
]
