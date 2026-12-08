"""架构边界与项目红线静态门禁（AST 扫描，0 额外依赖，秒级运行）。

将原本只写在 `AGENTS.md` 中的文字约定下沉为确定性代码门禁：
1. **Pydantic `extra="forbid"` 棘轮基线**：任何新增 `BaseModel` 子类必须显式声明
   `ConfigDict(extra="forbid")`，历史基线只允许缩减、不允许扩张；
2. **分层导入边界**：底层模块（`schemas`/`core`/`orchestration`/`db`/`llm`/`tools`/
   `knowledge`/`services`/`billing`/`security`）禁止新增对 `app.api` 的反向依赖；
3. **禁用遗留/高危顶层依赖**：`langchain` / `langchain_community` 禁止导入；
   `chromadb` 仅允许出现在可选后端 `chroma_backend.py`；
4. **公开发布防泄漏**：禁止在 `docs/thesis/` 下提交未发表论文 `.docx` / `.pdf`。
"""

from __future__ import annotations

import ast
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
APP_DIR = BACKEND_DIR / "app"

#: 禁止反向导入 `app.api` 的底层包集合
NON_API_LAYERS: frozenset[str] = frozenset(
    {
        "schemas",
        "core",
        "orchestration",
        "db",
        "llm",
        "tools",
        "knowledge",
        "services",
        "billing",
        "security",
    }
)

#: 允许导入 `chromadb` 的唯一可选后端路径
ALLOWED_CHROMA_FILES: frozenset[str] = frozenset(
    {"app/knowledge/services/vector_backends/chroma_backend.py"}
)

#: 历史遗留的反向导入基线（只允许删减，禁止新增）
LEGACY_REVERSE_API_IMPORTS: frozenset[str] = frozenset(
    {
        "app/core/captcha.py->app.api.rate_limit_middleware",
        "app/knowledge/api/endpoints.py->app.api.deps",
    }
)

#: 历史遗留的未声明 `extra="forbid"` 的 Pydantic BaseModel 基线（只允许缩减，禁止新增）
LEGACY_PYDANTIC_EXTRA_ALLOWLIST: frozenset[str] = frozenset(
    {
        "app/api/v1/endpoints/agent_tools.py:ToolCatalogOut",
        "app/api/v1/endpoints/auth_unified.py:EmailOtpRequestIn",
        "app/api/v1/endpoints/auth_unified.py:EmailOtpRequestOut",
        "app/api/v1/endpoints/auth_unified.py:EmailOtpVerifyIn",
        "app/api/v1/endpoints/auth_unified.py:OAuthExchangeIn",
        "app/api/v1/endpoints/auth_unified.py:OAuthProvidersOut",
        "app/api/v1/endpoints/growth.py:AnalyticsEventOut",
        "app/api/v1/endpoints/growth.py:FeedbackOut",
        "app/api/v1/endpoints/llm_routing.py:NodeRouteOut",
        "app/api/v1/endpoints/llm_routing.py:NodeRoutingOut",
        "app/api/v1/endpoints/search.py:WebSearchOut",
        "app/core/config.py:AdaptiveRetrievalConfig",
        "app/core/config.py:AgentConfig",
        "app/core/config.py:AppConfig",
        "app/core/config.py:BillingConfig",
        "app/core/config.py:CORSConfig",
        "app/core/config.py:CaptchaConfig",
        "app/core/config.py:DatabaseConfig",
        "app/core/config.py:EmailConfig",
        "app/core/config.py:FulltextConfig",
        "app/core/config.py:KnowledgeConfig",
        "app/core/config.py:LLMConfig",
        "app/core/config.py:LLMCostBudget",
        "app/core/config.py:LLMFallbackItem",
        "app/core/config.py:OAuthConfig",
        "app/core/config.py:OAuthProviderConfig",
        "app/core/config.py:OrchestrationConfig",
        "app/core/config.py:QuotaConfig",
        "app/core/config.py:RAGConfig",
        "app/core/config.py:RateLimitConfig",
        "app/core/config.py:RateLimitRule",
        "app/core/config.py:RateLimitRules",
        "app/core/config.py:RedisConfig",
        "app/core/config.py:ReferenceVerificationConfig",
        "app/core/config.py:RoutineConfig",
        "app/core/config.py:SearchConfig",
        "app/core/config.py:SecretsConfig",
        "app/core/config.py:StorageConfig",
        "app/llm/models/messages.py:LLMResponse",
        "app/llm/models/messages.py:Message",
        "app/llm/models/messages.py:StreamEvent",
        "app/llm/models/messages.py:ToolCall",
        "app/llm/models/messages.py:ToolSchema",
        "app/llm/models/messages.py:Usage",
        "app/orchestration/messages.py:AgentMessage",
        "app/schemas/admin_byok.py:ByokCost",
        "app/schemas/admin_byok.py:ByokCredentials",
        "app/schemas/admin_byok.py:ByokDormantUser",
        "app/schemas/admin_byok.py:ByokOverviewOut",
        "app/schemas/admin_byok.py:ByokProviderRow",
        "app/schemas/admin_byok.py:ByokTopUser",
        "app/schemas/admin_byok.py:ByokTotals",
        "app/schemas/admin_byok.py:ByokTrendPoint",
        "app/schemas/admin_byok.py:ByokUsers",
        "app/schemas/annotation.py:AnnotationOut",
        "app/schemas/annotation.py:ParagraphMatchOut",
        "app/schemas/api_key.py:ApiKeyOut",
        "app/schemas/auth.py:TokenExpirePayload",
        "app/schemas/auth.py:TokenOut",
        "app/schemas/auth.py:TokenRefresh",
        "app/schemas/auth.py:UserCreate",
        "app/schemas/auth.py:UserLogin",
        "app/schemas/auth.py:UserOut",
        "app/schemas/billing.py:ModelCostOut",
        "app/schemas/billing.py:ModelCostRow",
        "app/schemas/billing.py:ModelUsageBucket",
        "app/schemas/billing.py:ModelUsageOut",
        "app/schemas/billing.py:PlanOut",
        "app/schemas/billing.py:SubscriptionOut",
        "app/schemas/billing.py:UsageOut",
        "app/schemas/conversation.py:MessagePairOut",
        "app/schemas/corpus.py:CorpusListOut",
        "app/schemas/corpus.py:CorpusMatchResultOut",
        "app/schemas/intent.py:IntentResponse",
        "app/schemas/knowledge.py:KnowledgeDocumentList",
        "app/schemas/knowledge.py:KnowledgeDocumentOut",
        "app/schemas/knowledge.py:KnowledgeSearchIn",
        "app/schemas/knowledge.py:KnowledgeSearchItem",
        "app/schemas/knowledge.py:KnowledgeSearchOut",
        "app/schemas/knowledge.py:KnowledgeStatsOut",
        "app/schemas/llm_credential.py:LLMGenerationProbeOut",
        "app/schemas/routine.py:RefreshOut",
        "app/schemas/routine.py:RoutineIn",
        "app/schemas/routine.py:RoutineOut",
        "app/schemas/workspace.py:InviteOut",
        "app/schemas/workspace.py:MemberOut",
        "app/schemas/workspace.py:WorkspaceOut",
        "app/tools/search/models.py:WebSearchResult",
    }
)


def _iter_app_trees() -> list[tuple[str, str, ast.AST]]:
    results: list[tuple[str, str, ast.AST]] = []
    for py_file in sorted(APP_DIR.rglob("*.py")):
        rel = py_file.relative_to(BACKEND_DIR).as_posix()
        text = py_file.read_text(encoding="utf-8-sig", errors="replace")
        results.append((rel, text, ast.parse(text, filename=rel)))
    return results


def _iter_imported_modules(tree: ast.AST) -> list[str]:
    modules: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                modules.append(alias.name)
        elif isinstance(node, ast.ImportFrom) and node.module:
            modules.append(node.module)
    return modules


class TestPydanticStrictRatchet:
    def test_no_new_basemodel_without_extra_forbid(self) -> None:
        missing: set[str] = set()
        for rel, text, tree in _iter_app_trees():
            for node in ast.walk(tree):
                if not isinstance(node, ast.ClassDef):
                    continue
                base_names = []
                for base in node.bases:
                    if isinstance(base, ast.Name):
                        base_names.append(base.id)
                    elif isinstance(base, ast.Attribute):
                        base_names.append(base.attr)
                if "BaseModel" not in base_names:
                    continue
                segment = ast.get_source_segment(text, node) or ""
                if 'extra="forbid"' not in segment and "extra='forbid'" not in segment:
                    missing.add(f"{rel}:{node.name}")

        new_violations = sorted(missing - LEGACY_PYDANTIC_EXTRA_ALLOWLIST)
        assert new_violations == [], (
            '新增 Pydantic BaseModel 必须显式声明 `model_config = ConfigDict(extra="forbid")`：'
            f"{new_violations}"
        )

    def test_allowlist_has_no_stale_entries(self) -> None:
        existing_missing: set[str] = set()
        for rel, text, tree in _iter_app_trees():
            for node in ast.walk(tree):
                if not isinstance(node, ast.ClassDef):
                    continue
                base_names = [
                    b.id if isinstance(b, ast.Name) else b.attr
                    for b in node.bases
                    if isinstance(b, (ast.Name, ast.Attribute))
                ]
                if "BaseModel" not in base_names:
                    continue
                segment = ast.get_source_segment(text, node) or ""
                if 'extra="forbid"' not in segment and "extra='forbid'" not in segment:
                    existing_missing.add(f"{rel}:{node.name}")

        stale = sorted(LEGACY_PYDANTIC_EXTRA_ALLOWLIST - existing_missing)
        assert stale == [], (
            '以下模型已补齐 `extra="forbid"` 或已删除，请从 '
            f"`LEGACY_PYDANTIC_EXTRA_ALLOWLIST` 中移除以收紧棘轮：{stale}"
        )


class TestLayerImportBoundaries:
    def test_no_new_reverse_imports_to_api(self) -> None:
        found: set[str] = set()
        for rel, _text, tree in _iter_app_trees():
            parts = Path(rel).parts
            layer = parts[1] if len(parts) > 2 else "root"
            if layer not in NON_API_LAYERS:
                continue
            for mod in _iter_imported_modules(tree):
                if mod == "app.api" or mod.startswith("app.api."):
                    found.add(f"{rel}->{mod}")

        new_violations = sorted(found - LEGACY_REVERSE_API_IMPORTS)
        assert new_violations == [], f"底层模块禁止新增对 app.api 的反向导入：{new_violations}"

    def test_no_forbidden_legacy_packages(self) -> None:
        violations: list[str] = []
        for rel, _text, tree in _iter_app_trees():
            for mod in _iter_imported_modules(tree):
                top = mod.split(".")[0]
                if top in {"langchain", "langchain_community"}:
                    violations.append(f"{rel}->{mod}")
                elif top == "chromadb" and rel not in ALLOWED_CHROMA_FILES:
                    violations.append(f"{rel}->{mod}")
        assert (
            violations == []
        ), f"禁止引入已淘汰的 langchain 或在非可选后端中直接导入 chromadb：{violations}"


class TestPublicRepoHygiene:
    def test_no_thesis_manuscript_binaries_in_docs_thesis(self) -> None:
        thesis_dir = REPO_ROOT / "docs" / "thesis"
        if not thesis_dir.exists():
            return
        leaked = [
            p.relative_to(REPO_ROOT).as_posix()
            for p in thesis_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in {".docx", ".pdf"}
        ]
        assert leaked == [], f"禁止向公开仓库提交未发表论文定稿：{leaked}"
