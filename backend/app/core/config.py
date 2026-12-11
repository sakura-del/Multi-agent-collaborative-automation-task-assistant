"""应用配置系统。

基于 Pydantic Settings 实现：
- 默认值来自 `config/default.yaml`
- 环境变量（.env）覆盖默认配置
- 按子模块分组：app / database / redis / llm / rag / agent / orchestration
"""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, PydanticBaseSettingsSource, SettingsConfigDict


# 项目根目录解析（多种部署形态都要能读到 config/default.yaml）。
#
# 需要覆盖的三种布局：
#   1) 仓库内：<root>/backend/app/core/config.py      → <root>
#   2) 容器内（COPY 后）：/app/app/core/config.py      → /app（config 与 app 同级）
#   3) editable 安装：config.py 位于 site-packages，但 sys.path 里有真实包目录
#
# Plan 5 Task 8 两次踩坑：先是 parents[3] 在镜像里越界到 "/"；修完后又因为
# editable 安装让 __file__ 指向 site-packages，仍然找不到 /app/config。
# 因此这里综合「环境变量 > 包目录候选 > 当前工作目录」逐级探测。
def _resolve_project_root() -> Path:
    # 1) 显式覆盖（容器/自定义部署可用 MAA_PROJECT_ROOT 指定）
    explicit = os.getenv("MAA_PROJECT_ROOT")
    if explicit and (Path(explicit) / "config").is_dir():
        return Path(explicit).resolve()

    candidates: list[Path] = []

    # 2) 从 app 包的实际位置推断（优先，editable 安装下 __file__ 不可靠）
    try:
        import app as _app_pkg

        pkg_dir = Path(_app_pkg.__file__).resolve().parent  # .../app
        candidates.extend(
            [
                pkg_dir.parent,  # /app（容器）或 backend/（仓库）
                pkg_dir.parent.parent,  # 仓库根
                pkg_dir,  # 兜底
            ]
        )
    except Exception:  # pragma: no cover - 极端环境下导入失败
        pass

    # 3) 从本文件位置推断
    file_dir = Path(__file__).resolve().parent
    candidates.extend([file_dir.parents[i] for i in range(min(3, len(file_dir.parents)))])

    # 4) 当前工作目录（容器 WORKDIR=/app 时命中）
    candidates.append(Path.cwd())

    for candidate in candidates:
        if candidate and (candidate / "config" / "default.yaml").is_file():
            return candidate
    # 都没命中时返回最可能的根，后续读取会给出明确告警
    return candidates[0] if candidates else file_dir


PROJECT_ROOT = _resolve_project_root()
DEFAULT_CONFIG_PATH = PROJECT_ROOT / "config" / "default.yaml"
ENV_FILE = PROJECT_ROOT / ".env"

#: 平台模型路由必须成对声明的环境键（Issue #112）。
#:
#: 生产事故形态：`.env` 只覆盖了 `LLM__DEFAULT_MODEL`（Qwen），没写
#: `LLM__DEFAULT_PROVIDER`，pydantic-settings 会静默沿用 YAML 里的
#: `default_provider=deepseek`，模型名被发到 OpenCode Go → 400，且 400
#: 不触发降级 → 全站平台模型调用失败。启动期必须把这种「半覆盖」拦下。
_LLM_ROUTING_ENV_KEYS = ("LLM__DEFAULT_PROVIDER", "LLM__DEFAULT_MODEL")

#: provider → 对应凭据字段名（启动期凭据校验与 /health/ready 共用）。
LLM_PROVIDER_CREDENTIAL_FIELDS: dict[str, str] = {
    "openai": "openai_api_key",
    "glm": "glm_api_key",
    "qwen": "qwen_api_key",
    "deepseek": "deepseek_api_key",
}

#: 明显是示例值/占位符的 key 前缀与全值（与 /health/ready 的判定保持一致）。
_PLACEHOLDER_KEY_PREFIXES = ("your-", "your_", "sk-your", "placeholder")
_PLACEHOLDER_KEY_VALUES = {"changeme", "none", "todo", "xxx"}


def is_placeholder_credential(value: str | None) -> bool:
    """判断 API Key 是否明显是占位符/示例值（空字符串也视为占位）。"""
    key = (value or "").strip()
    if not key:
        return True
    lowered = key.lower()
    if lowered.startswith(_PLACEHOLDER_KEY_PREFIXES) or lowered in _PLACEHOLDER_KEY_VALUES:
        return True
    return lowered.startswith("<") and lowered.endswith(">")


def _explicit_llm_routing_env_keys() -> set[str]:
    """返回在**系统环境变量或 `.env`** 中显式出现的平台模型路由键。

    只查 `os.environ` 不够：Issue #112 的事故配置写在 `deploy/ecs/.env`
    里，pydantic-settings 会把 `.env` 当 dotenv 源加载，但不会告诉我们
    某个键到底来自哪里。这里同时扫描 `.env` 文件，启动期才能识别「只覆盖
    了 model、没覆盖 provider」的半配置。
    """
    found = {key for key in _LLM_ROUTING_ENV_KEYS if os.getenv(key, "").strip()}
    try:
        if ENV_FILE.is_file():
            for raw_line in ENV_FILE.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                key = key.strip().upper()
                if key in _LLM_ROUTING_ENV_KEYS and value.strip().strip("\"' "):
                    found.add(key)
    except OSError:  # pragma: no cover - 配置文件不可读不应阻塞启动
        pass
    return found


def _current_app_env() -> str:
    """当前运行环境（优先 `APP_ENV`/`APP__ENV`，供启动期校验判断严格程度）。"""
    return (os.getenv("APP_ENV") or os.getenv("APP__ENV") or "").strip().lower()


# ===== 子配置模型 =====


class AppConfig(BaseModel):
    """应用基础配置"""

    name: str = "VeriPaper"
    env: str = "development"  # development / staging / production
    debug: bool = True
    host: str = "0.0.0.0"
    port: int = 8000
    log_level: str = "DEBUG"
    log_format: str = "json"  # json / console
    # 文档上传与任务产物的受控存储目录（用户专属子目录隔离）
    upload_root: str = "/app/data/uploads"
    artifact_root: str = "/app/data/artifacts"
    max_upload_bytes: int = 30 * 1024 * 1024


class DatabaseConfig(BaseModel):
    """PostgreSQL 数据库配置"""

    url: str = Field(
        default="postgresql+asyncpg://maa:maa_secret_pwd@postgres:5432/multi_agent_assistant",
        description="异步数据库连接字符串",
    )
    pool_size: int = 10
    max_overflow: int = 20
    pool_recycle: int = 1800
    echo: bool = False
    # ===== 迁移到 Supabase 后新增（本地 postgres 保持默认即可）=====
    # Supabase 强制 TLS：开启后给 asyncpg 传 `ssl="require"`（DSN 里已写 sslmode 时不重复加）
    ssl_require: bool = False
    # transaction pooler（6543）不支持 prepared statement：
    # 开启后 asyncpg 传 statement_cache_size=0，
    # 同时让 SQLAlchemy 方言传 prepared_statement_cache_size=0。
    disable_prepared_statements: bool = False


class RedisConfig(BaseModel):
    """Redis 配置"""

    url: str = "redis://redis:6379/0"
    max_connections: int = 50
    #: Pub/Sub 专用连接池上限。订阅连接是**长连接**，与命令连接混用同一池时，
    #: 一批打开着的任务页就能把命令池占满，导致票据、限流、配额等普通命令
    #: 报 `MaxConnectionsError`（2026-11-24 生产事故：50 个订阅占满 50 连接，
    #: /ws-ticket 与 /health/ready 一起 500/503）。因此单独建池、单独限额。
    pubsub_max_connections: int = 100
    default_ttl: int = 3600


class LLMCostBudget(BaseModel):
    """LLM 成本预算（阶段0任务4）"""

    daily_token_limit: int = 1_000_000
    monthly_token_limit: int = 20_000_000
    alert_threshold: float = 0.8


class LLMFallbackItem(BaseModel):
    """模型降级链单项"""

    provider: str
    model: str


class LLMConfig(BaseModel):
    """LLM 配置"""

    default_provider: str = "openai"
    default_model: str = "gpt-4o-mini"
    # 单次 LLM 请求超时（秒）。规划 prompt 大、输出长，实测 27B 级模型
    # 30s 会直接 "Request timed out."；90s 能覆盖慢模型又不至于无限占用 worker。
    request_timeout: int = 90
    max_retries: int = 3
    # 校验/复盘专用调用超时（Issue #18）：这两类节点 prompt 大 + JSON 长输出，
    # 90s 全局值实测不够；0 = 跟随 request_timeout。
    # per-request 覆盖：openai SDK 的 create(timeout=...) 支持。
    call_timeout_validation: int = Field(default=180, ge=0)
    # 校验超时的**外层退避预算**（Issue #18）：超时不消耗 regeneration、不转人工，
    # 按固定退避重试；预算用尽才转人工。
    validation_timeout_retries: int = Field(default=2, ge=0)
    # LLM 层对「超时类错误」的内部重试上限（Issue #18）：90s×3 的确定性等待
    # 没有意义，超时类降到 1 次重试；429/5xx 仍走 max_retries。
    timeout_retries: int = Field(default=1, ge=0)
    # 全局 LLM 调用并发上限（进程级，跨任务/跨实例共享；见 app/llm/throttle.py）。
    # 任务调度器本身按 DAG 并行（单任务最多 5 个节点），N 个任务并发时
    # 上游瞬时请求数 = N × 5 —— 必须由这一层兜住，否则任何 key 都会被打爆。
    # 免费/低配额 key 建议经环境变量 LLM__MAX_CONCURRENCY=1 完全串行。
    max_concurrency: int = Field(default=3, ge=1)
    #: 平台模型是否支持图片输入（P2）。默认 False——当前 Qwen 是纯文本；
    #: 换视觉模型时设 `LLM__SUPPORTS_IMAGE=true`，会话能力端点与前端按钮
    #: 自动放开，不需要改代码。
    supports_image: bool = False
    # ===== 输出上限（按节点类型，Issue #22）=====
    # 目的：遏制「模型自由发挥」的输出成本（实测单节点峰值 4.2k tokens）。
    # ⚠️ 部分推理型/融合模型会把思考 token 计入 max_tokens（qiniu conatus 实测
    # max_tokens=20 时 content 全被 reasoning 吃掉），因此下限不可压太狠。
    max_tokens_planner: int = Field(default=3600, ge=256)
    max_tokens_executor: int = Field(default=2600, ge=300)
    max_tokens_validator: int = Field(default=1200, ge=256)
    max_tokens_reviewer: int = Field(default=1800, ge=256)
    # ===== 重试退避（Issue #22 / 低并发共享池兼容）=====
    # 共享免费池（并发≈1、RPM 极低）的 429 只能靠退避穿过：
    # 等待 = min(base × factor^(n-1), cap)，且厂商 Retry-After 优先。
    # 需要更长耐心时可设 LLM__MAX_RETRIES=6、LLM__RETRY_BACKOFF_CAP=60。
    retry_backoff_base: float = Field(default=3.0, gt=0.0)
    retry_backoff_factor: float = Field(default=2.0, gt=1.0)
    retry_backoff_cap: float = Field(default=60.0, gt=0.0)
    # ===== 节点级模型路由（混合处理，不单靠一个 API）=====
    # node_routing：节点类型（planner/search/extract/write/validate/review）→ 目标名；
    # 未命中的节点使用任务选择的模型（默认行为，向后兼容）。
    # routing_targets：目标名 → {provider, model, base_url, api_key, request_timeout, max_retries}。
    # .env 用 JSON 字符串配置，避免嵌套键解析歧义：
    #   LLM__NODE_ROUTING={"extract":"local","validate":"local","review":"local"}
    #   LLM__ROUTING_TARGETS={"local":{"provider":"custom","model":"...","base_url":"...","api_key":"..."}}
    node_routing: dict[str, str] = Field(default_factory=dict)
    routing_targets: dict[str, dict[str, Any]] = Field(default_factory=dict)
    # ===== 平台网关附加请求头（2026-11-26 平台模型切到 OpenCode Go）=====
    # 有些 OpenAI 兼容网关要求额外请求头才能路由：OpenCode Go 缺少
    # `x-opencode-session` 会直接 400 MissingSessionID，换成别的模型也会失败，
    # 所以必须让**平台**模型实例统一带上。只挂在 LLMManager 创建的实例上；
    # 用户 BYOK 端点不继承（不能把平台会话标识发给第三方端点）。
    # .env 用 JSON 字符串配置（与 node_routing 同一套解析）：
    #   LLM__EXTRA_HEADERS={"x-opencode-session": "ses_veripaper_platform"}
    extra_headers: dict[str, str] = Field(default_factory=dict)
    # ===== 按 provider 区分的附加请求头（2026-11-26 引入，2026-12-08 收口）=====
    # 背景：历史上平台链路曾混用 Qwen（model.rhdata.cn）与 OpenCode Go。
    # Issue #112 起平台模型**统一收口到 OpenCode Go**（provider=deepseek,
    # model=deepseek-v4.1-flash），`model.rhdata.cn` 已弃用；此字段保留给
    # 多网关/过渡期场景（OpenCode Go 要求 `x-opencode-session`，全量下发会把
    # 第三方会话标识发给其他网关，所以按 provider 精确挂载）。
    # 命中 provider 时**覆盖**（而不是合并）extra_headers，避免两套头混在一起。
    # .env JSON 例：
    #   LLM__PROVIDER_EXTRA_HEADERS={"deepseek": {"x-opencode-session": "ses_veripaper_platform"}}
    provider_extra_headers: dict[str, dict[str, str]] = Field(default_factory=dict)
    cost_budget: LLMCostBudget = LLMCostBudget()
    fallback_chain: list[LLMFallbackItem] = Field(default_factory=list)

    # 各厂商 API Key（从环境变量注入）
    openai_api_key: str | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    glm_api_key: str | None = None
    glm_base_url: str = "https://open.bigmodel.cn/api/paas/v4"
    qwen_api_key: str | None = None
    qwen_base_url: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    # DeepSeek：OpenAI 兼容协议，作为主模型 5xx 时的保底通道（Plan 5 答辩保障）
    deepseek_api_key: str | None = None
    deepseek_base_url: str = "https://api.deepseek.com/v1"
    # SiliconFlow（Issue #165）：跨厂商备用通道。2026-12-10 生产实测其
    # /chat/completions 无特殊请求头要求，Qwen/Qwen2.5-72B-Instruct 首 token
    # 约 2s，可作 deepseek 平台网关的异构兜底（fallback_chain 里显式声明
    # provider=siliconflow 时使用这里的 key/base_url）。
    siliconflow_api_key: str | None = None
    siliconflow_base_url: str = "https://api.siliconflow.cn/v1"

    # ===== BYOK（用户自带模型密钥，Issue #15）=====
    byok_allow_insecure_base_url: bool = False
    """自定义端点是否允许 `http://` 与 80 端口。

    **只在本地联调时打开**（对接本机 vLLM / 假 OpenAI 服务）。生产必须为 false：
    模型的 prompt 与结果都会走这条链路，明文传输等于把用户论文内容广播到链路上。
    """

    byok_allow_private_base_url: bool = False
    """自定义端点是否允许私网 / 环回地址。

    **只在本地联调时打开**：生产打开等于把服务器变成内网探测器
    （`127.0.0.1`、`172.18.0.x`、`169.254.169.254` 全部可达）。
    关闭时，创建阶段拦 IP 字面量，运行时再拦 DNS 解析结果。
    """

    byok_failure_threshold: int = Field(default=3, ge=1, le=10)
    """连续失败多少次自动把凭据置为 `invalid`。

    计数来源：手动「测试连接」失败 + 运行时鉴权失败（401/403）。
    达阈值后任务会直接拒绝使用该凭据，而不是每次跑到一半才报错。
    用户换 key 或重新测试成功会清零并恢复 `active`。
    """

    def credential_for(self, provider: str) -> str | None:
        """返回指定 provider 对应的平台 API Key（未知 provider 返回 None）。"""
        field_name = LLM_PROVIDER_CREDENTIAL_FIELDS.get(provider.strip().lower())
        if not field_name:
            return None
        value = getattr(self, field_name, None)
        return value if isinstance(value, str) else None

    @model_validator(mode="after")
    def _validate_model_provider_pairing(self) -> LLMConfig:
        """静态错配检查（Issue #112）：`deepseek` provider 不能搭配外厂模型名。

        这里只做**纯静态**判断（不读环境变量、不要求凭据），因为本模型会被
        `Settings` 类字段默认值以空参数构造一次（`llm: LLMConfig = LLMConfig()`），
        任何依赖环境/凭据的严格校验都会在 import 阶段误杀（alembic 迁移进程
        即因此崩溃过一次）。生产/预发环境的成对声明与凭据校验放在应用启动
        路径显式调用 `validate_platform_llm_routing(settings)`（拿到合并后的
        最终配置，且不污染 import）。
        """
        provider = self.default_provider.strip().lower()
        model = self.default_model.strip().lower()
        foreign_model_prefixes = ("qwen", "gpt-", "claude", "glm-", "ernie", "gemini")
        if provider == "deepseek" and model.startswith(foreign_model_prefixes):
            raise ValueError(
                f"平台模型路由错配：default_provider='deepseek'（OpenCode Go）"
                f"不能搭配模型 {self.default_model!r}。请改回 deepseek-v4.1-flash"
                "（Issue #112）。"
            )
        return self


class SecretsConfig(BaseModel):
    """应用级密钥（BYOK 凭据加密，Issue #15）。

    `encryption_key` 是**主密钥**，用于派生两把子密钥（HKDF-SHA256）：
    - 加密子密钥：AES-256-GCM，加密用户模型 API Key；
    - 指纹子密钥：HMAC-SHA256，用于去重/审计，不可逆。

    ## 为什么独立于 `JWT_SECRET_KEY`

    JWT 密钥会因安全事件轮换（本项目已轮换过一次口令/令牌策略）。若复用同一把，
    轮换 JWT 会让所有已存凭据**永久不可解**，用户只能全部重填。密钥分离后，
    两者可以各自轮换、各自记录事故。

    ## 格式

    32 字节，base64 或 hex 均可。生成方式见 `.env.example`：
    `python -c "import base64,os;print(base64.b64encode(os.urandom(32)).decode())"`

    为空时，任何凭据读写都会抛 `CredentialCipherUnavailable`（503），
    **不会**退化成「明文存储」或「用 JWT 密钥凑合」。
    """

    encryption_key: str = ""


class RAGConfig(BaseModel):
    """RAG 知识库配置（阶段5填充）"""

    embedding_model: str = "BAAI/bge-large-zh"
    # local = 本机 SentenceTransformers；siliconflow = 托管 Embeddings API
    embedding_provider: str = "local"
    siliconflow_api_key: str | None = None
    siliconflow_base_url: str = "https://api.siliconflow.cn/v1"
    # 免费 BGE-M3 的 2000 RPM / 500000 TPM 只使用 80%，给在线查询留余量
    embedding_rpm: int = Field(default=1600, gt=0)
    embedding_tpm: int = Field(default=400000, gt=0)
    embedding_batch_size: int = Field(default=64, gt=0)
    reranker_model: str = "BAAI/bge-reranker-large"
    # 重排后端：bge = 本机 FlagEmbedding；siliconflow = 托管 Rerank API；
    # none = 不重排（RRF 融合序直接截断）。Issue #48 Phase 2A 新增：生产镜像
    # 不装 FlagEmbedding 时 bge 不可用，必须能切到托管重排，而不是静默降级成
    # Mock（Mock 对中文 query + 英文摘要会给 0 分，等于把证据全打乱）。
    reranker_provider: str = "bge"
    # SiliconFlow Rerank 模型（/rerank 接口，OpenAI 兼容鉴权）
    siliconflow_rerank_model: str = "BAAI/bge-reranker-v2-m3"
    reranker_rpm: int = Field(default=1200, gt=0)
    reranker_tpm: int = Field(default=200000, gt=0)
    reranker_timeout_seconds: float = Field(default=30.0, gt=0)
    chunk_size: int = 512
    chunk_overlap: int = 64
    retrieval_top_k: int = 10
    rerank_top_k: int = 5
    # Chroma 服务地址。**默认空 = 不连服务端**（本地嵌入/内存模式），
    # 只有 docker-compose 显式注入 RAG__CHROMA_HOST=chroma 时才走 HTTP 客户端。
    # 历史缺陷：默认值曾是 "chroma"（容器 DNS 名），导致本地/CI 试图解析不存在的主机。
    chroma_host: str = ""
    chroma_port: int = 8000
    # ===== 向量后端选择（2026-11 迁移 Supabase pgvector）=====
    # pgvector = 生产唯一在用的后端；chroma = 旧实现，现在需要可选依赖 `[chroma]`，
    # 生产镜像不安装它（4 个上游未修复 CVE，见 SECURITY.md（依赖策略））。
    # 默认 pgvector：镜像里没有 chromadb，默认值再指向 chroma 只会在首次向量操作时炸。
    vector_backend: str = "pgvector"
    # pgvector 连接串。留空 → 复用 database.url（整库迁 Supabase 后同源，少一套配置）。
    # ⚠️ 只写 .env，不写进代码/文档；支持 pooler DSN（6543）。
    pgvector_dsn: str = ""
    pgvector_table: str = "knowledge_vectors"
    # 索引类型：hnsw（默认，无需训练）/ ivfflat（省内存，需按数据量调 lists）/ none
    pgvector_index: str = "hnsw"
    pgvector_hnsw_m: int = 16
    pgvector_hnsw_ef_construction: int = 64
    pgvector_ivfflat_lists: int = 100
    # 同步连接池：向量检索是同步调用，池大小按并发检索量给（不是按请求量）
    pgvector_pool_min_size: int = 1
    pgvector_pool_max_size: int = 5
    # 15s：实测国内→Supabase eu-west-1 单次建连 6~8s，5s 会让池一直取不到连接
    pgvector_pool_timeout: float = 15.0
    pgvector_connect_timeout: int = 15
    # Supabase 的 statement_timeout 兜底：慢查询不应把请求线程长期占住
    pgvector_statement_timeout_ms: int = 15000
    # 留空 = 由 DSN 决定；Supabase 建议 "require"
    pgvector_sslmode: str = ""
    # 默认关闭 prepared statement（psycopg 传 prepare_threshold=None）。两个原因：
    # 1) transaction pooler（6543）不支持命名预编译语句；
    # 2) **通用计划用不上 HNSW 有序扫描**——`ORDER BY embedding <=> $1` 的距离依赖参数值，
    #    服务端一旦走 generic plan 就退化成 Seq Scan + Sort（2026-11-03 Supabase 实测：
    #    常量字面量能走 Index Scan，非恒定表达式走 Sort）。每次现解析的代价远小于全表排序。
    pgvector_disable_prepared_statements: bool = True
    # 仅集成测试/临时库：允许运行时建表建索引（生产由 alembic 负责）
    pgvector_auto_migrate: bool = False


class AgentConfig(BaseModel):
    """Agent 配置（阶段3填充）"""

    max_concurrency: int = 4
    message_timeout: int = 60


class EmailConfig(BaseModel):
    """邮件发送与账号生命周期配置（Phase 1 P1-C）。

    设计原则：**未配置 SMTP 时绝不阻塞注册**——`sender="logging"`（默认）只把
    验证/重置链接写进日志，前端仍可用；配置 SMTP 后自动切换到真实投递。
    """

    sender: Literal["logging", "smtp"] = "logging"
    from_address: str = "no-reply@localhost"
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""  # 只进 .env，不要写进 yaml
    smtp_use_tls: bool = True
    verify_token_ttl_hours: int = 24
    reset_token_ttl_hours: int = 24
    """token 有效期（小时）。过期 token 一律拒绝。"""
    frontend_base_url: str = "http://localhost:5173"
    """用于拼接前端确认页链接（`{base}/verify-email?token=...`）。"""

    require_verified_login: bool = False
    """登录是否要求邮箱已验证（2026-11-13）。

    默认 **False**：铁律是「未配置 SMTP 时绝不阻塞用户」——sender=logging 时
    验证邮件发不出去，开了门禁会把本地开发 / CI 全部锁在门外。
    生产（SMTP=Resend）在 .env 显式设 true。"""

    verification_resend_cooldown_seconds: int = 60
    """重发验证邮件的按邮箱冷却（秒）。防滥发；响应消息不区分命中与否。"""


class RateLimitRule(BaseModel):
    """单条限流规则（Phase 1 P1-D）：窗口内允许次数 + 窗口长度。"""

    limit: int = Field(default=60, ge=0)
    """窗口内允许请求数；``0`` = 全部拒绝。"""

    window_seconds: int = Field(default=60, ge=1)


class RateLimitRules(BaseModel):
    """各动作独立限额。字段固定（便于用 `RATE_LIMIT__RULES__AUTH_LOGIN__LIMIT` 覆盖）。

    ⚠️ 每条规则都必须有实际路由使用（`tests/test_rate_limit_coverage_and_quota.py`
    双向校验：所有写端点有规则、所有规则标签存在）。
    """

    auth_login: RateLimitRule = RateLimitRule(limit=5, window_seconds=60)
    """登录：60 秒 5 次（Issue #11 M-3，原 10 次）。

    实测 10 次/60 秒时「10 次失败都不触发 429」，第 11 次才限——慢速爆破一天能试 7200 次。
    收紧到 5 次后配合账号维度的失败退避（见 `login_failure_limit`）才形成两层防护。
    """
    auth_register: RateLimitRule = RateLimitRule(limit=5, window_seconds=3600)
    auth_otp_request: RateLimitRule = RateLimitRule(limit=30, window_seconds=3600)
    """验证码发送：独立于 `auth_register` 的桶（2026-11-23 用户决定放宽）。

    原先把 `email-otp/request` 挂在注册桶（5 次/小时/IP）上，与注册、密码重置、
    邮箱验证共用；校园/公司共享出口下，几个人正常登录就能耗光整栋楼的配额
    （本仓库 E2E 自己撞过两次）。放宽 IP 维度不等于放弃防护——单邮箱 60 秒冷却、
    单码 5 次尝试、600 秒过期仍逐条生效，那才是防刷码/防撞库的主防线。
    """

    task_create: RateLimitRule = RateLimitRule(limit=30, window_seconds=3600)
    task_control: RateLimitRule = RateLimitRule(limit=60, window_seconds=3600)
    """任务确认/人工控制/WS ticket：高频交互操作，限额相对宽松。"""

    # 上传是「整夹批量」场景：一次最多可传 50 个文件（见 KnowledgeDocumentService），
    # 20/小时会让正常批量上传在中途就开始 429（2026-11-30 生产事故根因之一）。
    # 上传体积已由 AppConfig.max_upload_bytes 限制，限流只防脚本滥用，放宽到 300/小时。
    upload: RateLimitRule = RateLimitRule(limit=300, window_seconds=3600)
    search: RateLimitRule = RateLimitRule(limit=60, window_seconds=60)
    verify: RateLimitRule = RateLimitRule(limit=30, window_seconds=60)
    template_write: RateLimitRule = RateLimitRule(limit=20, window_seconds=3600)
    """模板上传/删除：要解压校验 docx（zip 解析 + XML 扫描），不宜高频。"""

    template_render: RateLimitRule = RateLimitRule(limit=10, window_seconds=60)
    """模板渲染：跑 docxtpl + python-docx 重打包，单次开销最大，限额最严。"""

    analytics: RateLimitRule = RateLimitRule(limit=120, window_seconds=60)
    """轻量漏斗埋点上报：允许正常页面浏览事件，防止恶意灌库。"""

    feedback: RateLimitRule = RateLimitRule(limit=10, window_seconds=3600)
    """站内反馈提交：防刷限流。"""

    billing_redeem: RateLimitRule = RateLimitRule(limit=10, window_seconds=3600)
    """兑换码核销（Issue #167）：登录后可写，防单账号暴力枚举卡密。

    32^12 组合本身不可枚举，但撞库/脚本仍应被计量；10 次/小时 != 不能正常使用
    （正常用户一次成功就结束，失败也多是手抄错）。
    """

    monitoring_report: RateLimitRule = RateLimitRule(limit=30, window_seconds=3600)
    """前端异常上报（Issue #168）：浏览器异常风暴/恶意灌入都需要源头限流。

    正常前台一个用户一天撞不到几次未捕获异常；30 次/小时/IP 足够排障，
    又不会让单客户端把「异常表」刷爆。
    """

    account_delete: RateLimitRule = RateLimitRule(limit=5, window_seconds=3600)
    """自助注销（Issue #170）：不可逆且带级联删除，单账号 5 次/小时足够。

    正常用户一生只注销一次；限流防的是「脚本反复注销/重建账号」刷资源，
    同时保留因密码输错重试的余量（422 也计入）。
    """

    share_link: RateLimitRule = RateLimitRule(limit=20, window_seconds=3600)
    """创建/吊销任务分享链接（Issue #172）：低频管理操作，独立桶。"""

    share_view: RateLimitRule = RateLimitRule(limit=120, window_seconds=60)
    """公开分享快照读取（Issue #172）：GET 无鉴权，防 token 枚举/页面爬取。"""


class CaptchaConfig(BaseModel):
    """注册人机验证（ALTCHA 自托管 PoW，2026-11-13）。

    为什么是 ALTCHA 而不是 Turnstile/reCAPTCHA：Cloudflare 官方声明 Turnstile
    **不支持中国大陆**（大陆探针实测 60s 加载不完），Google 域名更不可用；
    ALTCHA 的挑战生成/校验全在本后端，无第三方请求、无跨境数据传输。
    """

    enabled: bool = False
    """默认关闭：本地开发/CI 不该被验证码挡住（与「未配 SMTP 不阻塞」同一原则）。
    生产 .env 显式 `CAPTCHA__ENABLED=true`。"""

    hmac_secret: str = ""
    """挑战签名密钥。**必须与 JWT 密钥不同**：一个泄露不该连带另一个。
    enabled=true 而它为空时，主程序拒绝启动（见 `app/main.py` 校验）。"""

    algorithm: str = "PBKDF2/SHA-256"
    """PoW v2 的 KDF。PBKDF2 是浏览器原生可得、GPU 收益低的默认档。"""

    cost: int = Field(default=5000, ge=1, le=2_000_000)
    """迭代次数。移动端实测建议 3000~8000：再高会让低端机卡 5s+。"""

    ttl_seconds: int = Field(default=600, ge=30, le=3600)
    """挑战有效期（秒）。也是「已用 nonce」记录的保留时长。"""

    bind_ip: bool = True
    """是否把客户端 IP 指纹绑定进挑战（防「一处解、批量用」）。
    IPv6 前缀变化频繁的网络（移动网）可能造成误拒——真出问题再关。"""


class BillingConfig(BaseModel):
    """计费口径（Issue #15 BYOK）。

    只回答一个问题：用户用自己的模型时，平台还要不要收「篇数」。
    """

    byok_consumes_review_quota: bool = False
    """BYOK 任务是否仍消耗套餐的每月篇数。

    默认 **false**：算力由用户自己付费，平台再扣篇数等于双重收费。
    打开后行为与平台模型一致（适合「BYOK 只是换个模型，服务仍由平台提供」的定价）。

    注意：token 日配额不受本开关影响 —— BYOK 任务**始终**不预扣平台 token。
    """

    cost_output_ratio: float = Field(default=0.3, ge=0.0, le=1.0)
    """历史任务没有输入/输出拆分时，用于成本估算的输出占比。

    2026-11-16 之前的任务只存 `used_tokens` 总量，无法还原拆分；
    估算时按该比例拆分并标记 `split_estimated=true`，不伪装成实测值。
    """

    free_max_documents: int = Field(default=15, ge=1, le=50)
    """免费版使用平台模型时单次任务允许的最大文献篇数上限（Issue #61 P0-3 控成本）。"""


class RateLimitConfig(BaseModel):
    """速率限制与按用户配额（Phase 1 P1-D）。

    设计原则：**Redis 不可用时全部 fail-open 放行**——限流是旁路能力，
    组件故障绝不能拖垮业务请求。
    """

    enabled: bool = True
    backend: Literal["redis", "memory"] = "redis"
    """`redis` 多进程共享；`memory` 单进程（测试/单机）。"""

    key_prefix: str = "ratelimit"
    trust_proxy: bool = False
    """是否信任网关传来的客户端 IP。默认 False（直连 / 本地开发）。

    开启后只读 **`X-Real-IP`**（由 nginx 无条件覆盖写），**不读 `X-Forwarded-For`**：
    XFF 的第一段是客户端自己写的，信它等于让任何人换一个限流桶就绕过限额。
    开启前提：源站只接受可信反代（Cloudflare）回源，见 `deploy/ecs/nginx-api-tls.conf`
    的 `set_real_ip_from` 与 `ecs-deployment.md` §17。
    """

    login_failure_limit: int = Field(default=10, ge=1)
    """同一账号在窗口内允许的连续失败次数，超过即临时锁定（Issue #11 M-3）。"""

    login_failure_window_seconds: int = Field(default=900, ge=60)
    """失败计数窗口 / 锁定时长（秒）。默认 15 分钟。"""

    rules: RateLimitRules = RateLimitRules()


class QuotaConfig(BaseModel):
    """按用户 token 配额（Phase 1 P1-D）。"""

    enabled: bool = True
    daily_token_limit: int = Field(default=1_000_000, ge=-1)
    """每日 token 上限；``-1`` = 不限制，``0`` = 全拒。与 llm.cost_budget 数值对齐。"""

    window_seconds: int = Field(default=86_400, ge=1)
    """配额窗口长度；默认 86400 = 按 **UTC 日** 重置。"""

    key_prefix: str = "quota"


class OrchestrationConfig(BaseModel):
    """调度器配置（阶段4填充）"""

    max_retry: int = 3
    retry_backoff_base: int = 1
    retry_backoff_factor: int = 3


class RoutineConfig(BaseModel):
    """定时重跑 / 增量刷新（Issue #27）。

    调度跑在**应用进程内**（单 uvicorn worker，见 entrypoint.sh）：
    每分钟扫一次到期的 routine，用 `UPDATE ... WHERE next_run_at <= now`
    原子认领，多进程部署也不会重复跑（认领失败即跳过）。
    """

    enabled: bool = True
    """关闭后不再扫描排期（已排期的记录保留，重新打开即恢复）。"""

    tick_seconds: int = Field(default=60, ge=5)
    """扫描间隔。"""

    batch_size: int = Field(default=5, ge=1, le=50)
    """单次扫描最多认领多少条，避免一次拉起太多任务把模型配额打满。"""

    overlap_days: int = Field(default=7, ge=0, le=90)
    """窗口左端回退天数：文献源有索引延迟，严格从上次运行时刻切会漏文章。"""

    max_queries: int = Field(default=5, ge=1, le=10)
    """每次刷新最多用几条检索式（取任务计划的前 N 条）。"""

    max_results_per_query: int = Field(default=20, ge=1, le=50)
    """单条检索式最多取多少篇。"""

    max_new_per_run: int = Field(default=30, ge=1, le=100)
    """单次刷新最多纳入多少篇新文献（摘要 prompt 的长度上限，防止爆上下文）。"""

    manual_cooldown_seconds: int = Field(default=600, ge=0)
    """手动刷新的冷却时间：同一任务两次手动刷新之间至少间隔这么久。"""

    default_cadence: str = "weekly"
    """新建排期时的默认频率（weekly / monthly）。"""


class ReferenceVerificationConfig(BaseModel):
    """引用真实性核验配置（Issue #3 / 计划 §2.5）。

    核验本身不调用 LLM，只与外部权威元数据源（CrossRef / OpenAlex）比对；
    `mode` 决定核验结论对校验结果的影响力度：
    - ``off``：不追加核验检查（报告形状与历史版本一致）；
    - ``report``（默认）：advisory，只记录不参与通过判定，避免外部源波动误伤任务；
    - ``enforce``：未找到 / 元数据不符导致校验不通过（可定向重生成修复）。
    """

    enabled: bool = True
    mode: Literal["off", "report", "enforce"] = "report"
    intercept_unverified: bool = False
    """开启时未通过核验（元数据不符 / 未找到）的条目会被剔出参考文献列表。"""

    similarity_threshold: float = Field(default=0.90, ge=0.0, le=1.0)
    """标题相似度阈值：低于该值视为「未找到」（DOI 已解析成功时判「元数据不符」）。"""

    year_tolerance: int = Field(default=1, ge=0)
    cache_ttl_seconds: int = Field(default=604800, ge=0)
    """核验结论缓存 TTL（秒），默认 7 天。"""

    request_timeout_seconds: float = Field(default=20.0, gt=0.0)
    total_timeout_seconds: float = Field(default=20.0, gt=0.0)
    """单节点核验总预算（秒）：整体超预算时全部候选降级为「未核验」，不阻塞任务。"""

    max_concurrency: int = Field(default=2, ge=1)
    """核验外呼并发上限；未配 `contact_email` 时处于公共池（约 1 req/s），故默认压到 2。"""

    verify_offline_tasks: bool = False
    """离线清单任务（冻结语料）是否也做外部核验；默认 false（零外呼、可复现）。"""

    contact_email: str = ""
    """礼貌池联系方式。⚠️ 受已知配置优先级缺陷影响（YAML 作为 init 参数优先级高于环境变量），
    当前只能改 `config/default.yaml`；写 `REFERENCE_VERIFICATION__CONTACT_EMAIL` 环境变量不生效。"""

    user_agent: str = (
        "maa-literature-review/0.1 "
        "(+https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant)"
    )
    max_retries: int = Field(default=1, ge=0)


class FulltextConfig(BaseModel):
    """OA 自动正文抓取（Issue #73 Phase A）。"""

    enabled: bool = True
    max_documents_per_task: int = Field(default=8, ge=1, le=20)
    per_document_timeout_seconds: float = Field(default=20.0, gt=0.0)
    total_timeout_seconds: float = Field(default=60.0, gt=0.0)
    max_concurrency: int = Field(default=4, ge=1, le=8)
    unpaywall_email: str = ""
    """Unpaywall 要求带 email；为空时 resolver 跳过 Unpaywall（不匿名调用）。"""
    core_api_key: str = ""
    license_whitelist: list[str] = Field(
        default_factory=lambda: [
            "cc-by",
            "cc-by-4.0",
            "cc-by-3.0",
            "cc-by-sa",
            "cc-by-nc",
            "cc0",
            "public-domain",
            "arxiv",
            "pmc-oa",
            "elsevier-oa",
        ]
    )


class KnowledgeConfig(BaseModel):
    """知识库上传/索引行为。

    `async_indexing=True` 时上传请求只落库（`indexing`）后立即返回，解析/分块/
    远程 embedding 由后台任务完成——大 PDF 在请求内处理会超过 Cloudflare 边缘
    100s 上限，浏览器拿到无 CORS 头的错误页，误报「网络连接中断」。
    测试环境设为 false 走同步处理（TestClient + 内存/文件 SQLite 后台任务跨
    event loop 不可控）。
    """

    async_indexing: bool = True
    # 同名文档在窗口内重复上传时复用已有记录而不是新建：
    # 上传响应可能在网络中断时丢失，客户端自动重试会重复落库（2026-12-01 生产
    # 事故：6 篇文献被重试成 20+ 条重复文档）。0 表示关闭该去重。
    upload_dedupe_window_seconds: int = Field(default=900, ge=0, le=86400)


class AdaptiveRetrievalConfig(BaseModel):
    """自适应文献检索（过采样 + 三轮扩检 + 分级配额）。

    设计原则：**宁可多召回后淘汰，也不在召回阶段丢好文献**。当前主检只取
    计划里的第一条检索式、每条最多 10 篇，评测集只有 0.5% 召回——本配置把
    R1 扩为「多检索式 × 过采样」，R2/R3 仅在质量池不够时才触发。

    所有阈值都在 0–3 的相关度尺度上（与该计划的 Tier 定义一致）。
    """

    enabled: bool = True
    """总开关：关闭后检索行为与历史版本完全一致（dense/preset 逻辑不变）。"""

    oversample_ratio: float = Field(default=3.0, ge=1.0, le=5.0)
    """R1 单轮召回目标倍数：`ceil(target * ratio)` 进入候选池。"""

    max_candidates: int = Field(default=120, ge=10, le=300)
    """候选池硬上限（防止多检索式 × 过采样把上下文/外呼预算打爆）。"""

    max_primary_queries: int = Field(default=5, ge=1, le=10)
    """R1/R2 最多使用几条检索式（计划里的 search_queries 全量，而不是仅第一条）。"""

    per_query_min_results: int = Field(default=10, ge=1, le=50)
    per_query_max_results: int = Field(default=30, ge=1, le=50)
    """单条检索式请求的条数范围（受 `MAX_SEARCH_RESULTS=50` 上限约束）。"""

    tier1_min_relevance: float = Field(default=2.2, ge=0.0, le=3.0)
    """Tier1 核心文献：相关度 ≥ 该值，优先填满目标篇数。"""

    tier2_min_relevance: float = Field(default=1.5, ge=0.0, le=3.0)
    """Tier2 支撑文献：相关度在 [tier2, tier1) 区间，仅用于补足缺口。"""

    llm_refine_band_low: float = Field(default=1.3, ge=0.0, le=3.0)
    llm_refine_band_high: float = Field(default=2.3, ge=0.0, le=3.0)
    """LLM 精判的边界带：只有落在这个区间的条目才花一次 LLM 调用复核。"""

    llm_refine_limit: int = Field(default=40, ge=1, le=80)
    """单次检索最多精判多少条（防止边界带过宽时 LLM 成本失控）。"""

    enable_embedding: bool = True
    """是否使用 BGE-M3 向量相似度参与主体分（失败自动降级为纯词面）。"""

    enable_llm_refine: bool = True
    """是否启用边界带 LLM 精判（失败自动降级为词面+向量分）。"""

    snowball_enabled: bool = True
    """R3 是否允许 1 跳引文滚雪球（复用 OpenAlex referenced_works / cites:）。"""

    snowball_seed_count: int = Field(default=5, ge=1, le=10)
    """滚雪球使用的种子篇数（取当前质量池最高分）。"""

    total_timeout_seconds: float = Field(default=90.0, gt=0.0)
    """自适应检索总预算；超预算时使用已完成的候选池继续，不阻塞任务。"""


class CORSConfig(BaseModel):
    """CORS 跨域配置"""

    allow_origins: list[str] = Field(
        default_factory=lambda: ["http://localhost:5173", "http://localhost:3000"]
    )
    #: 按正则放行（用于 Cloudflare Pages 的 `<hash>.<project>.pages.dev` 预览域名）。
    #: 为什么不能只靠 allow_origins：预览域名每次部署都变，逐个枚举不可维护；
    #: 而 `allow_credentials=True` 时浏览器禁止 `*`。**必须限定到本项目前缀**。
    allow_origin_regex: str = ""
    allow_credentials: bool = True
    allow_methods: list[str] = Field(default_factory=lambda: ["*"])
    allow_headers: list[str] = Field(default_factory=lambda: ["*"])
    #: 跨域时需要暴露给前端的响应头。`Content-Disposition` 不带上的话，
    #: 前端拿不到下载文件名（浏览器默认只暴露 6 个安全头）。
    expose_headers: list[str] = Field(
        default_factory=lambda: ["Content-Disposition", "X-Total-Count"]
    )


class StorageConfig(BaseModel):
    """文档存储配置：本地磁盘 / S3 兼容对象存储（七牛云 Kodo、Cloudflare R2）。

    **默认 local**：不配置任何变量时行为与引入对象存储之前完全一致，
    单元测试与开源本地部署都不需要云凭据。

    七牛云的两处硬性要求（否则报 SignatureDoesNotMatch）：

    - 签名版本必须是 `s3v4`；
    - 寻址必须是 **virtual-hosted**（`bucket.endpoint/key`），path 样式不被接受。
    """

    backend: str = "local"  # local | s3
    s3_endpoint: str = ""
    s3_region: str = "cn-east-1"
    s3_bucket: str = ""
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    #: 对象键前缀（最终 key = `{prefix}/{user_id}/{uuid}{ext}`）
    s3_prefix: str = "uploads"
    s3_addressing_style: str = "virtual"
    #: 预签名直链有效期（秒）。S3 协议上限 604800（7 天）。
    presign_expires_seconds: int = 900


# ===== 顶层 Settings =====


class SearchConfig(BaseModel):
    """联网搜索配置（会话/Agent 场景，2026-11-19 用户决策）。

    ## 为什么默认 Tavily

    - 一把 key 即可用、返回结构化结果（url/title/content），无需自建索引；
    - 用户提供的 Tavily 密钥已验证可用，先作为默认；DeepSeek 自带搜索
      需要额外的公网端点（用户本地 harness 不可达），待需要时再评估切换。

    provider 留口子：后续增加 deepseek / serper 等只需实现 provider 接口。
    """

    enabled: bool = True
    provider: str = "tavily"
    tavily_api_key: str | None = None
    timeout_s: int = Field(default=20, ge=5, le=60)
    max_results: int = Field(default=6, ge=1, le=10)
    #: basic = 1 credit/次；advanced 更贵（用户要求「免费/低成本优先」）
    search_depth: str = "basic"
    #: 单条结果 content 截断（控制注入上下文体积）
    snippet_chars: int = Field(default=500, ge=100, le=2000)


class OAuthProviderConfig(BaseModel):
    """单个 OAuth 提供方凭据（client_id 与 client_secret 缺一不可）。"""

    client_id: str = ""
    client_secret: str = ""

    @property
    def enabled(self) -> bool:
        return bool(self.client_id.strip() and self.client_secret.strip())


class OAuthConfig(BaseModel):
    """第三方 OAuth 一键登录配置（Google / GitHub）。"""

    google: OAuthProviderConfig = Field(default_factory=OAuthProviderConfig)
    github: OAuthProviderConfig = Field(default_factory=OAuthProviderConfig)
    frontend_base_url: str = ""
    """前端回调根地址；留空时回退到 email.frontend_base_url。"""

    backend_base_url: str = ""
    """后端公网根地址（用于拼接精确的 redirect_uri，留空则由请求 URL 推导）。"""


class MonitoringConfig(BaseModel):
    """异常监控配置（Issue #168）。

    使用内置聚合（`error_report` 表 + 管理台面板）而不是必须外接 SaaS：
    生产环境当前没有 Sentry/GlitchTip 账号，内置方案可离线验收、数据不出境；
    如需外接，后续可在同一采集点加 exporter，不影响本配置语义。
    """

    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    """总开关；关闭后前端上报仍返回 202，但不再落库（也便于压测/演练）。"""

    max_message_chars: int = Field(default=2000, ge=200, le=10_000)
    max_stack_chars: int = Field(default=8000, ge=1000, le=50_000)


class QueueConfig(BaseModel):
    """独立任务 Worker 与持久任务队列配置（Issue #172）。

    ``kind="database"``（默认）时：Web 进程只负责把任务动作写入 DB 队列表
    ``task_job``，由独立 worker 容器轮询执行；这是**跨进程**解耦，Web 重启
    或 worker 重启都不会丢队列里的任务。

    ``kind="inline"`` 表示回到历史行为（Web 进程内 asyncio 协程），
    仅用于本地调试与降级；生产必须用 database 模式。

    ``kind="redis"`` 预留给后续 Redis Streams 方案，当前未实现（启动会报错）。
    """

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    """总开关（默认关，显式开启才走持久队列）。

    为什么默认关：默认值会被所有环境继承——测试/本地没有 worker 消费，
    若默认开启，任务提交后只会写队列而永远不执行。生产在部署了 worker
    之后通过 ``QUEUE__ENABLED=true`` 显式开启，测试与本地保持历史进程内行为。
    """

    kind: str = Field(default="database", pattern="^(database|inline|redis)$")
    worker_id: str = ""
    """worker 标识；留空时由主机名 + pid 生成，并允许 CLI 覆盖。"""

    poll_interval_ms: int = Field(default=500, ge=50, le=10_000)
    """worker 轮询间隔（无任务时）。"""

    heartbeat_seconds: int = Field(default=15, ge=3, le=120)
    """运行中任务的存活心跳周期，供恢复机制回收僵尸任务。"""

    stale_after_seconds: int = Field(default=180, ge=30, le=3600)
    """超过该时长未心跳的 running 任务视为僵尸，允许其它 worker 接管。"""

    max_attempts: int = Field(default=3, ge=1, le=10)
    """单个任务动作失败后的最大尝试次数（超过转 failed）。"""

    dedupe_queued: bool = True
    """同一任务同一动作还在排队时，重复投递直接复用（避免抖动重复入队）。"""

    priority_default: int = Field(default=5, ge=0, le=100)
    """默认优先级（数值越大越先执行；用户交互类动作可用更高优先级）。"""

    estimated_job_seconds: int = Field(default=120, ge=10, le=3600)
    """单个任务动作的估算耗时，用于「预计等待时间」提示（不保证准确）。"""

    estimated_concurrency: int = Field(default=2, ge=1, le=64)
    """估算等待时间时假设的并发消费数（与 worker ``--concurrency`` 对齐）。"""


class Settings(BaseSettings):
    """全局配置入口。

    加载顺序（**优先级由低到高**）：
    1. 类字段默认值
    2. `config/default.yaml`（仅作为默认值基线）
    3. `.env` 文件
    4. 系统环境变量（嵌套字段用 `__` 分隔）

    历史缺陷（P1，2026-10-19 修复）：旧实现 `Settings(**yaml_defaults)` 把 yaml 当作
    **init 参数**传入，而 pydantic-settings 中 init 参数优先级最高，导致
    「yaml 压过 .env / 环境变量」——Issue #3 的 `contact_email` 因此只能手改 yaml。
    现改为 `settings_customise_sources` 里插入**最低优先级**的 yaml 源。
    """

    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE),
        env_file_encoding="utf-8",
        env_nested_delimiter="__",
        extra="ignore",
        case_sensitive=False,
    )

    app: AppConfig = AppConfig()
    database: DatabaseConfig = DatabaseConfig()
    redis: RedisConfig = RedisConfig()
    llm: LLMConfig = LLMConfig()
    rag: RAGConfig = RAGConfig()
    agent: AgentConfig = AgentConfig()
    orchestration: OrchestrationConfig = OrchestrationConfig()
    routine: RoutineConfig = RoutineConfig()
    reference_verification: ReferenceVerificationConfig = ReferenceVerificationConfig()
    fulltext: FulltextConfig = FulltextConfig()
    knowledge: KnowledgeConfig = KnowledgeConfig()
    adaptive_retrieval: AdaptiveRetrievalConfig = AdaptiveRetrievalConfig()
    email: EmailConfig = EmailConfig()
    oauth: OAuthConfig = OAuthConfig()
    captcha: CaptchaConfig = CaptchaConfig()
    secrets: SecretsConfig = SecretsConfig()
    billing: BillingConfig = BillingConfig()
    rate_limit: RateLimitConfig = RateLimitConfig()
    monitoring: MonitoringConfig = MonitoringConfig()
    quota: QuotaConfig = QuotaConfig()
    search: SearchConfig = SearchConfig()
    cors: CORSConfig = CORSConfig()
    storage: StorageConfig = StorageConfig()
    queue: QueueConfig = QueueConfig()

    # ===== JWT 鉴权（阶段0任务3） =====
    jwt_secret_key: str = "change-me-in-production"
    jwt_algorithm: str = "HS256"
    jwt_access_token_expire_minutes: int = 60
    jwt_refresh_token_expire_days: int = 7
    jwt_refresh_reuse_grace_seconds: int = Field(default=60, ge=0)
    """旧 refresh 被重放时的宽限期（秒），见 Issue #11 M-1。

    为什么需要：浏览器开两个标签页时，access 过期会让两边**同时**发起刷新，
    第二个必然拿到 401。若一律按「令牌被窃取」处理并作废整个家族，用户每小时
    都会被自己的浏览器踢下线。宽限期内只拒绝这次重放、不连坐；
    超过宽限期仍被重放才认定是窃取，作废该用户全部令牌。``0`` = 关闭宽限（最严格）。
    """

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: Any,
        env_settings: Any,
        dotenv_settings: Any,
        file_secret_settings: Any,
    ) -> tuple[Any, ...]:
        """把 `default.yaml` 插到**最低优先级**（仅高于类默认值）。

        pydantic-settings 按返回顺序依次尝试，**先命中者赢**。因此
        「env → dotenv → yaml」保证环境变量能覆盖 yaml，而 yaml 仍作为基线生效。
        """
        return (
            init_settings,
            env_settings,
            dotenv_settings,
            _YamlDefaultsSource(settings_cls),
            file_secret_settings,
        )

    @field_validator(
        "app",
        "database",
        "redis",
        "llm",
        "rag",
        "agent",
        "orchestration",
        "reference_verification",
        "email",
        "oauth",
        "secrets",
        "billing",
        "rate_limit",
        "quota",
        "cors",
        "storage",
        "queue",
        mode="before",
    )
    @classmethod
    def _ensure_dict(cls, v: Any) -> Any:
        """允许 Pydantic 把环境变量注入的字符串/字典正确解析为子模型。"""
        if v is None:
            return {}
        return v


def validate_platform_llm_routing(config: Settings) -> None:
    """生产/预发环境平台模型路由启动期 Fail-Fast（Issue #112）。

    **为什么是显式函数而不是 `Settings` 的 model_validator**：`Settings` 的
    类字段默认值 `llm: LLMConfig = LLMConfig()` 会在模块 import 阶段用空参数
    构造一次；任何依赖环境变量/凭据的校验放在 `Settings` 构造期，都会误伤
    「import settings 但不启动应用」的进程（生产 alembic 迁移进程实测因此
    崩溃，Issue #112 部署事故）。所以严格校验只在**应用启动路径**显式调用。

    检查项（仅 production/staging）：
    1. 显式覆盖 `LLM__DEFAULT_MODEL` 时必须同时显式覆盖
       `LLM__DEFAULT_PROVIDER`（事故根因：只改 model 不改 provider）；
    2. 所选 provider 的 API Key 必须存在且不是占位符
       （deterministic/custom 跳过）。

    静态错配（如 provider=deepseek 配 qwen 模型名）由 `LLMConfig` 的
    model_validator 在所有环境兜住，不依赖本函数。
    """
    strict = config.app.env.strip().lower() in {
        "production",
        "staging",
    } or _current_app_env() in {"production", "staging"}
    if not strict:
        return

    explicit = _explicit_llm_routing_env_keys()
    if "LLM__DEFAULT_MODEL" in explicit and "LLM__DEFAULT_PROVIDER" not in explicit:
        raise ValueError(
            "平台模型路由配置不完整：检测到显式设置 LLM__DEFAULT_MODEL，"
            "但未显式设置 LLM__DEFAULT_PROVIDER。请在部署环境变量中成对声明，"
            "例如 LLM__DEFAULT_PROVIDER=deepseek + LLM__DEFAULT_MODEL=deepseek-v4.1-flash"
            "（Issue #112）。"
        )

    provider = config.llm.default_provider.strip().lower()
    if provider in {"deterministic", "custom"}:
        return
    if is_placeholder_credential(config.llm.credential_for(provider)):
        raise ValueError(
            f"平台模型路由缺少凭据：default_provider={provider!r} 需要配置"
            f" LLM__{provider.upper()}_API_KEY，当前为空或仍是占位符"
            "（Issue #112）。"
        )


def _load_yaml_defaults() -> dict:
    """加载 default.yaml 作为默认配置基线。文件不存在时返回空字典。"""
    if not DEFAULT_CONFIG_PATH.exists():
        return {}
    with DEFAULT_CONFIG_PATH.open("r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    if not isinstance(data, dict):
        return {}
    return data


class _YamlDefaultsSource(PydanticBaseSettingsSource):
    """把 `config/default.yaml` 作为**最低优先级**配置源（P1 缺陷修复）。

    为什么不用 `Settings(**yaml_defaults)`：那是 init 参数，优先级高于环境变量，
    会让 `.env` / 部署环境变量彻底失效（Issue #3 的 `contact_email` 即受此害）。
    """

    def get_field_value(self, field: Any, field_name: str) -> tuple[Any, str, bool]:
        # 本源一次性返回整个 yaml 字典，故逐字段读取不走这里
        return None, field_name, False

    def __call__(self) -> dict[str, Any]:
        return _load_yaml_defaults()


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """获取全局配置单例。

    使用 lru_cache 保证全应用共享同一份配置对象，
    避免重复读取文件。测试时调用 `get_settings.cache_clear()` 重置。

    yaml 基线由 `Settings.settings_customise_sources` 以最低优先级注入，
    因此 `.env` 与系统环境变量可以正常覆盖它（P1 缺陷修复）。
    """
    return Settings()


# 便于直接 `from app.core.config import settings`
settings = get_settings()
