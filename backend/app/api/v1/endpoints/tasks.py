"""任务生命周期 HTTP adapter（Plan 2 Task 5）。

路由只做 HTTP 校验与响应映射，全部业务委托给 `TaskExecution` 深模块：

    POST   /api/v1/tasks                          创建文献综述任务
    GET    /api/v1/tasks                          当前用户任务列表
    GET    /api/v1/tasks/{task_id}                任务快照
    POST   /api/v1/tasks/{task_id}/plan/approve   确认规划
    POST   /api/v1/tasks/{task_id}/control        人工控制
    GET    /api/v1/tasks/{task_id}/events         事件回放
    POST   /api/v1/tasks/{task_id}/refresh        增量检索新文献（Issue #27）
    GET    /api/v1/tasks/{task_id}/refreshes      刷新历史
    GET/PUT/DELETE /api/v1/tasks/{task_id}/routine 定时重跑排期
    GET    /api/v1/tasks/{task_id}/corpus         语料锁定清单（人工收集模式）
    POST   /api/v1/tasks/{task_id}/corpus/items   追加语料条目（幂等去重）
    POST   /api/v1/tasks/{task_id}/corpus/match-docs 上传文档与条目配对
    POST   /api/v1/tasks/{task_id}/corpus/confirm 确认锁定语料并启动规划

鉴权：全部端点要求 Bearer access token；跨用户访问统一 404。
语料写端点（items / match-docs / confirm）同时支持 API Key（`tasks:write` scope），
便于 Agent 工具代用户导入语料；读端点同样兼容双通道。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Annotated, Any, Literal
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    get_current_active_user,
    get_current_user_or_api_key,
    require_scope,
)
from app.api.v1.endpoints.reference_library import MAX_SAVE_ITEMS, RejectedItemOut
from app.billing.services.plan_service import PlanService
from app.core.config import get_settings
from app.core.exceptions import ValidationException
from app.core.logging import get_logger
from app.core.quota import QuotaService
from app.db.models.user import User
from app.db.session import get_db
from app.knowledge.services.reference_library_service import ReferenceLibraryService
from app.orchestration.contracts import STATUS_GROUPS, TaskSnapshot, TaskStatus
from app.orchestration.services.task_corpus import TaskCorpusService
from app.orchestration.services.task_execution import TaskExecution
from app.orchestration.services.task_submission import submit_review_task
from app.schemas.corpus import (
    CorpusAddRequest,
    CorpusConfirmRequest,
    CorpusListOut,
    CorpusMatchDocsRequest,
    CorpusMatchResultOut,
)
from app.schemas.routine import RefreshOut, RoutineIn, RoutineOut
from app.schemas.task import (
    MatrixFillGapOut,
    MatrixFillGapRequest,
    PlanApproval,
    TaskControl,
    TaskCountsOut,
    TaskCreate,
    TaskCreateOut,
    TaskEventPage,
    TaskSummaryOut,
)
from app.schemas.task_draft import TaskDraftOut, TaskDraftPut
from app.services.task_draft_service import DraftConflictError, TaskDraftService
from app.tools.csl.models import CslItem, csl_item_from_bibliography_entry
from app.tools.literature.diagram_builder import SurveyDiagramsResponse
from app.tools.literature.idea_card_builder import IdeaCardsResponse

logger = get_logger(__name__)

router = APIRouter(prefix="/tasks", tags=["tasks"])

#: 列表页的状态分组。**必须与前端 `utils/task-status.ts` 的
#: `needsUserAction` / `isActive` 完全一致**：两边定义漂移会让顶部数字
#: 与筛出来的条数对不上（点「待我确认 3」却只列出 2 条）。
StatusGroup = Literal["all", "needs_me", "active", "done", "ended"]

_STATUS_GROUP_STATUSES = STATUS_GROUPS


# ===== 任务参考文献沉淀入引用库（Issue #99） =====


class SaveTaskReferencesRequest(BaseModel):
    """将任务参考文献沉淀入引用库的请求参数（Issue #99）。"""

    model_config = ConfigDict(extra="forbid")

    exclude_retracted: bool = Field(
        default=True,
        description="是否默认跳过已标记撤稿的参考文献，避免污染用户引用库",
    )


class SaveTaskReferencesOut(BaseModel):
    """任务参考文献沉淀入库回执（Issue #99）。

    字段语义与 `POST /api/v1/reference-library` 的 `SaveResponse` 一致，
    额外补充 `skipped_retracted`，让前端如实告知用户「跳过了几条已撤稿文献」。
    """

    model_config = ConfigDict(extra="forbid")

    created: int
    skipped: int
    merged: int = 0
    skipped_retracted: int = 0
    rejected: list[RejectedItemOut] = Field(default_factory=list)


def _is_retracted_entry(entry: Mapping[str, Any]) -> bool:
    """判定参考文献条目是否已标记撤稿（Issue #31 的质量标记）。"""
    if entry.get("is_retracted") is True:
        return True
    flags = entry.get("quality_flags")
    return isinstance(flags, list) and "retracted" in flags


def get_task_execution(request: Request) -> TaskExecution:
    """从应用状态取任务运行时（lifespan 中初始化）。"""
    execution = getattr(request.app.state, "runtime", None)
    if not isinstance(execution, TaskExecution):
        raise RuntimeError("任务运行时未初始化")
    return execution


async def get_visible_workspace_ids(
    # ⚠️ 必须用**双通道**依赖：若这里写 `get_current_active_user`（JWT only），
    # 用 API Key 调 `GET /tasks` 会在这一步 401 —— 而 `POST /tasks` 却是 201
    # （因为建任务端点没有这个依赖）。首版就是这样，实测「同一 Key 列任务 401、
    # 建任务 201」，排查了半天。
    current_user: Annotated[User, Depends(get_current_user_or_api_key)],
    db: Annotated[Any, Depends(get_db)],
) -> list[UUID]:
    """当前用户所属的工作区 id 列表（任务归属双轨用）。

    为什么单独抽成依赖：可见性口径要在**所有**任务读取端点一致生效
    （列表、详情、事件、产物下载）。散落在各端点里手写查询，
    漏一处就是一次越权。

    返回空列表时，`TaskExecution` 会退化成旧的 owner-only 行为 ——
    这也是未加入任何工作区的用户（绝大多数存量用户）走的最短路径。
    """
    from sqlalchemy import select

    from app.db.models.workspace import WorkspaceMember

    rows = await db.execute(
        select(WorkspaceMember.workspace_id).where(WorkspaceMember.user_id == current_user.id)
    )
    return [row[0] for row in rows.all()]


def build_quota_service() -> QuotaService | None:
    """按配置构造配额服务；`quota.enabled=false` 时返回 None（调用方跳过检查）。

    独立成函数便于测试直接验证「关闭配额时不检查」，也避免在模块导入期建 Redis 连接。
    """
    cfg = get_settings().quota
    if not cfg.enabled:
        return None
    return QuotaService(
        redis_client=_quota_redis_client(),
        daily_limit=cfg.daily_token_limit,
        window_seconds=cfg.window_seconds,
        key_prefix=cfg.key_prefix,
    )


def _quota_redis_client() -> Any | None:
    """配额专用 Redis 客户端（短超时；不可用时返回 None → `QuotaService` fail-open 放行）。"""
    try:
        import redis.asyncio as aioredis

        return aioredis.from_url(
            get_settings().redis.url,
            socket_connect_timeout=1.0,
            socket_timeout=1.0,
            decode_responses=False,
        )
    except Exception:  # pragma: no cover - 依赖缺失/构造失败时的兜底
        return None


def get_quota_service(request: Request) -> QuotaService | None:
    """从应用状态取配额服务（lifespan 中构造一次并复用）。

    复用同一实例有两个好处：不必每请求建 Redis 连接；且与 `TaskExecution`
    内的实例一致（提交时预扣、完成时退还作用于同一份配置）。
    """
    runtime = getattr(request.app.state, "runtime", None)
    quota = getattr(runtime, "_quota", None)
    if quota is not None:
        return quota  # type: ignore[no-any-return]
    # 未接线（如测试/独立构造）时按配置兜底构造；`enabled=false` 会返回 None
    return build_quota_service()


def get_plan_service(request: Request) -> PlanService:
    """构造套餐服务（Phase 2 计费）。

    ## 为什么用独立的 session factory 而不是请求级 session

    `PlanService` 内部会开**多个**短事务（查订阅、原子扣减、读用量），
    每个方法都 `commit`。若与端点的 `get_db` 共用同一个 session：

    - `commit` 会让端点那边已加载的 ORM 对象过期；
    - 随后访问属性触发懒加载 IO，在 async 上下文里可能撞 `MissingGreenlet`
      （实测就是这么炸的）。

    所以套餐服务走自己的 session（与 `runtime` 的 `session_factory` 同源），
    事务边界互不干扰。

    优先级：`app.state.plan_service`（测试注入）→ `runtime` 的 factory → 报错。
    """
    injected = getattr(request.app.state, "plan_service", None)
    # 鸭子类型而非 isinstance：测试常注入轻量 stub（只实现当前用例用到的方法），
    # 强制 isinstance 会逼测试去构造真实 service（连带 DB 依赖）。
    # 判定用 `require_feature`（**工作区端点也调它**，而 stub 未必实现扣篇数）。
    if injected is not None and hasattr(injected, "require_feature"):
        return injected  # type: ignore[no-any-return]

    runtime = getattr(request.app.state, "runtime", None)
    session_factory = getattr(runtime, "_session_factory", None)
    if session_factory is None:
        raise RuntimeError("套餐服务未初始化：runtime 缺少 session_factory")
    return PlanService(session_factory)


ExecutionDep = Annotated[TaskExecution, Depends(get_task_execution)]
CurrentUserDep = Annotated[User, Depends(get_current_active_user)]
#: 双通道鉴权（Phase 2 开放 API）：`X-API-Key` 优先，其次 Bearer。
#: **只用于开放端点**（任务读写与产物下载）；Key 管理端点仍强制 JWT only。
ApiUserDep = Annotated[User, Depends(get_current_user_or_api_key)]
QuotaDep = Annotated["QuotaService | None", Depends(get_quota_service)]
PlanServiceDep = Annotated[PlanService, Depends(get_plan_service)]
WorkspaceIdsDep = Annotated[list[UUID], Depends(get_visible_workspace_ids)]

#: 端点 scope 依赖（只对 Key 认证的请求生效；JWT 请求直接放行）。
TasksReadScope = Annotated[None, Depends(require_scope("tasks:read"))]
TasksWriteScope = Annotated[None, Depends(require_scope("tasks:write"))]
ArtifactsReadScope = Annotated[None, Depends(require_scope("artifacts:read"))]


@router.post(
    "",
    response_model=TaskCreateOut,
    status_code=201,
    summary="创建文献综述任务",
)
async def create_task(
    payload: TaskCreate,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
    plan_service: PlanServiceDep,
    db: Annotated[Any, Depends(get_db)],
    quota: QuotaDep = None,
) -> TaskCreateOut:
    """创建任务：**先查凭据，再查篇数，最后查 token**。

    ## 检查顺序（不能颠倒）

    0. **模型凭据**（BYOK）—— 不存在/停用是用户能立刻修的，且不能因此白扣篇数；
    1. **篇数（月，套餐）** —— 用户可理解的限制，可通过升级/等下月解决；
    2. **token（日，成本护栏）** —— 内部保护，用户无法自行解决。

    反过来会让用户先看到「token 预算用尽」这种他无法理解的错误，
    而他真正撞的是篇数限制。

    ## 所有检查必须在 `execution.submit` 之前

    先建后拒会留下一个注定失败的僵尸任务，且用户已消耗一次建任务限额。

    ## 篇数扣减**不退还**

    任务失败也消耗了真实算力，所以篇数不退。这与 token 预扣不同
    （token 在任务终态按实际用量退还差额）。

    ## BYOK 的计费口径（Issue #15）

    - **token：始终不预扣** —— 算力由用户自费，平台再收一遍等于双重收费；
    - **篇数：默认免** —— 开关 `BILLING__BYOK_CONSUMES_REVIEW_QUOTA=true`
      时与平台模型一致（适合「服务仍由平台提供」的定价）。
    """
    task_id = await submit_review_task(
        db=db,
        user_id=current_user.id,
        payload=payload,
        execution=execution,
        plan_service=plan_service,
        quota=quota,
    )
    try:
        await TaskDraftService().delete(db, current_user.id)
    except Exception:
        logger.warning("task_draft_cleanup_failed", user_id=str(current_user.id))
    # 人工收集语料的任务创建后停在 waiting_human：必须如实回显真实状态，
    # 否则前端会按 planning 渲染并在「规划中」空转（不启动 _plan）。
    create_status = (
        TaskStatus.WAITING_HUMAN.value
        if payload.corpus_mode == "manual_collect"
        else TaskStatus.PLANNING.value
    )
    return TaskCreateOut(task_id=task_id, status=create_status)


# ===== 语料锁定（人工收集文献）=====


@router.get(
    "/{task_id}/corpus",
    response_model=CorpusListOut,
    summary="读取语料锁定清单",
)
async def get_task_corpus(
    task_id: UUID,
    current_user: ApiUserDep,
    _scope: TasksReadScope,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> CorpusListOut:
    """人工收集模式的语料清单与配对状态（只读）。

    任务不存在/跨用户统一 404；状态不匹配不报错（详情页轮询要永远拿得到）。
    """
    return await TaskCorpusService(db).get_corpus(current_user.id, task_id)


@router.post(
    "/{task_id}/corpus/items",
    response_model=CorpusListOut,
    status_code=status.HTTP_201_CREATED,
    summary="向语料清单追加条目",
)
async def add_task_corpus_items(
    task_id: UUID,
    payload: CorpusAddRequest,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> CorpusListOut:
    """追加题录（按归一化题名/DOI 幂等去重）。

    双通道鉴权：JWT 与 API Key（`tasks:write`）都可用 —— Agent 工具要能代用户
    批量导入语料；状态不对（非 manual_collect / 不在 waiting_human）返回 400。
    """
    try:
        return await TaskCorpusService(db).add_items(current_user.id, task_id, payload)
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


@router.post(
    "/{task_id}/corpus/match-docs",
    response_model=CorpusMatchResultOut,
    summary="上传文档与语料条目配对",
)
async def match_task_corpus_docs(
    task_id: UUID,
    payload: CorpusMatchDocsRequest,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> CorpusMatchResultOut:
    """把已上传知识库文档配到语料条目（手动绑定优先，其余自动匹配）。

    跨用户/不存在的文档一律 400（不暴露「这个 id 属于别人」）。
    """
    try:
        return await TaskCorpusService(db).match_uploaded_docs(current_user.id, task_id, payload)
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


@router.post(
    "/{task_id}/corpus/confirm",
    response_model=CorpusListOut,
    status_code=status.HTTP_202_ACCEPTED,
    summary="确认锁定语料并启动规划",
)
async def confirm_task_corpus(
    task_id: UUID,
    payload: CorpusConfirmRequest,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> CorpusListOut:
    """确认语料锁定（写 strict_corpus / locked_document_ids / document_ids）并启动规划。

    规划在后台异步执行，因此返回 202 + 锁定后的清单；状态推进后的快照由
    `GET /tasks/{task_id}` 轮询获取。
    """
    try:
        return await TaskCorpusService(db).confirm_and_start(
            current_user.id, task_id, payload, execution=execution
        )
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


@router.get("/counts", response_model=TaskCountsOut, summary="任务分组计数")
async def task_counts(
    execution: ExecutionDep,
    current_user: ApiUserDep,
    workspace_ids: WorkspaceIdsDep,
    _scope: TasksReadScope,
    q: Annotated[str | None, Query(max_length=100, description="标题关键词")] = None,
) -> TaskCountsOut:
    """五个分组计数（全部 / 待我处理 / 进行中 / 已完成 / 失败·取消）。

    分页之后不能再用当前页 `len(items)` 当统计：每页只有 20 条，
    「全部任务」会从真实总数变成 20。这里一条 GROUP BY 取全量计数。

    `all` == `needs_me` + `active` + `done` + `ended`：四个分组覆盖全部状态。
    `ended` 是终态但未成功的分组（失败 / 已终止），它必须存在——
    否则总数会比各分组之和多出一截，用户不知道差额是哪来的（Issue #188）。
    """
    by_status = await execution.task_status_counts(
        current_user.id, workspace_ids=workspace_ids, query=q
    )

    def total(group: str) -> int:
        statuses = _STATUS_GROUP_STATUSES[group]
        if statuses is None:
            return sum(by_status.values())
        return sum(by_status.get(status, 0) for status in statuses)

    return TaskCountsOut(
        all=total("all"),
        needs_me=total("needs_me"),
        active=total("active"),
        done=total("done"),
        ended=total("ended"),
    )


@router.get("", response_model=list[TaskSummaryOut], summary="列出当前用户任务")
async def list_tasks(
    execution: ExecutionDep,
    current_user: ApiUserDep,
    workspace_ids: WorkspaceIdsDep,
    _scope: TasksReadScope,
    response: Response,
    skip: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    status_group: Annotated[StatusGroup, Query(description="状态分组")] = "all",
    q: Annotated[str | None, Query(max_length=100, description="标题关键词")] = None,
) -> list[TaskSummaryOut]:
    """分页列出可见任务（个人任务 + 我所属工作区的任务，按最近更新时间倒序）。

    总数走 `X-Total-Count` 响应头而不是塞进 body：body 保持数组，
    老客户端（只读数组）不受影响；新前端用它算总页数。

    ⚠️ 跨域时该头必须出现在 CORS `expose_headers` 里，否则浏览器
    只暴露 6 个安全头，前端读到的永远是 null（表现为「只有 1 页」）。

    ## 为什么筛选与搜索也走服务端

    分页之后，前端本地筛选只能筛当前 20 条：用户点「待我确认」会漏掉
    第 2 页之后的待办，搜索也搜不到。所以状态分组与关键词必须和
    skip/limit 一起下推到 SQL，`X-Total-Count` 返回的是**过滤后**的总数。
    """
    statuses = _STATUS_GROUP_STATUSES[status_group]
    response.headers["X-Total-Count"] = str(
        await execution.count_tasks(
            current_user.id, workspace_ids=workspace_ids, statuses=statuses, query=q
        )
    )
    snapshots = await execution.list_tasks(
        current_user.id,
        skip=skip,
        limit=limit,
        workspace_ids=workspace_ids,
        statuses=statuses,
        query=q,
    )
    return [
        TaskSummaryOut(
            task_id=snapshot.task_id,
            status=snapshot.status,
            title=snapshot.title,
            plan_version=snapshot.plan_version,
            revision=snapshot.revision,
            created_at=snapshot.created_at,
            updated_at=snapshot.updated_at,
        )
        for snapshot in snapshots
    ]


@router.get("/draft", response_model=TaskDraftOut | None, summary="获取当前用户的建任务云端草稿")
async def get_task_draft(
    current_user: CurrentUserDep,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskDraftOut | None:
    return await TaskDraftService().get(db, current_user.id)


@router.put("/draft", response_model=TaskDraftOut, summary="保存/更新当前用户的建任务云端草稿")
async def put_task_draft(
    payload: TaskDraftPut,
    current_user: CurrentUserDep,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskDraftOut | JSONResponse:
    try:
        return await TaskDraftService().upsert(db, current_user.id, payload)
    except DraftConflictError as exc:
        conflict_detail = {
            "code": "DRAFT_CONFLICT",
            "message": "云端草稿已在其他设备更新",
            "cloud": exc.current.model_dump(mode="json"),
        }
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "error_code": "DRAFT_CONFLICT",
                "message": "云端草稿已在其他设备更新",
                "details": {"cloud": conflict_detail["cloud"]},
                "detail": conflict_detail,
            },
        )


@router.delete(
    "/draft", status_code=status.HTTP_204_NO_CONTENT, summary="清除当前用户的建任务云端草稿"
)
async def delete_task_draft(
    current_user: CurrentUserDep,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> None:
    await TaskDraftService().delete(db, current_user.id)


@router.get("/{task_id}", response_model=TaskSnapshot, summary="查询任务快照")
async def get_task(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    workspace_ids: WorkspaceIdsDep,
    _scope: TasksReadScope,
) -> TaskSnapshot:
    """返回任务状态、规划、子任务与复盘报告（个人任务或我所属工作区的任务）。"""
    return await execution.get_snapshot(current_user.id, task_id, workspace_ids=workspace_ids)


@router.post(
    "/{task_id}/plan/approve",
    response_model=TaskSnapshot,
    summary="确认规划并开始执行",
)
async def approve_plan(
    task_id: UUID,
    payload: PlanApproval,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
) -> TaskSnapshot:
    """确认规划：revision 必须等于当前 plan_version。"""
    return await execution.approve_plan(current_user.id, task_id, payload.revision)


@router.post("/{task_id}/control", response_model=TaskSnapshot, summary="人工控制任务")
async def control_task(
    task_id: UUID,
    payload: TaskControl,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
) -> TaskSnapshot:
    """pause / resume / cancel / retry_node / supply_input / replan。"""
    return await execution.control(current_user.id, task_id, payload.to_contract())


@router.post(
    "/{task_id}/refresh",
    response_model=RefreshOut,
    status_code=202,
    summary="增量检索新文献（手动刷新）",
)
async def start_refresh(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
) -> RefreshOut:
    """对已完成任务重跑检索，只保留新增文献并生成增量摘要（Issue #27）。

    后台执行：立刻返回 `running` 记录，前端轮询 `GET /{task_id}/refreshes`。
    不扣「篇数」（刷新不是新综述），token 用量记在记录里。
    """
    refresh = await execution.start_refresh(current_user.id, task_id, trigger="manual")
    return RefreshOut.model_validate(refresh)


@router.post(
    "/{task_id}/matrix/fill-gap",
    response_model=MatrixFillGapOut,
    summary="研究空白矩阵空格子定向补检索",
)
async def fill_matrix_gap(
    task_id: UUID,
    payload: MatrixFillGapRequest,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
) -> MatrixFillGapOut:
    """针对证据矩阵中的单个研究子问题执行定向补检索并重算矩阵格子（Issue #32 Phase 3）。"""
    result = await execution.fill_matrix_gap(
        current_user.id,
        task_id,
        question_index=payload.question_index,
        query=payload.query,
    )
    return MatrixFillGapOut.model_validate(result)


@router.get(
    "/{task_id}/refreshes",
    response_model=list[RefreshOut],
    summary="刷新历史（最新在前）",
)
async def list_refreshes(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksReadScope,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> list[RefreshOut]:
    rows = await execution.list_refreshes(current_user.id, task_id, limit=limit)
    return [RefreshOut.model_validate(row) for row in rows]


@router.get(
    "/{task_id}/routine",
    response_model=RoutineOut | None,
    summary="读取定时重跑排期",
)
async def get_routine(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksReadScope,
) -> RoutineOut | None:
    routine = await execution.get_routine(current_user.id, task_id)
    return RoutineOut.model_validate(routine) if routine is not None else None


@router.put(
    "/{task_id}/routine",
    response_model=RoutineOut,
    summary="新建/更新定时重跑排期",
)
async def save_routine(
    task_id: UUID,
    payload: RoutineIn,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
) -> RoutineOut:
    routine = await execution.save_routine(
        current_user.id,
        task_id,
        enabled=payload.enabled,
        cadence=payload.cadence,
        notify=payload.notify,
    )
    return RoutineOut.model_validate(routine)


@router.delete(
    "/{task_id}/routine",
    status_code=204,
    summary="删除定时重跑排期",
)
async def delete_routine(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksWriteScope,
) -> Response:
    await execution.delete_routine(current_user.id, task_id)
    return Response(status_code=204)


@router.get("/{task_id}/events", response_model=TaskEventPage, summary="回放任务事件")
async def list_events(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: TasksReadScope,
    after: Annotated[int, Query(ge=0)] = 0,
) -> TaskEventPage:
    """返回 after 之后的递增事件，用于断线重连补拉。"""
    events = await execution.events_after(current_user.id, task_id, after)
    next_event_id = events[-1].event_id if events else after
    return TaskEventPage(events=events, next_event_id=next_event_id)


@router.get(
    "/{task_id}/artifacts/{artifact_id}",
    summary="下载任务导出产物（Markdown/DOCX）",
    response_class=FileResponse,
)
async def download_artifact(
    task_id: UUID,
    artifact_id: str,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: ArtifactsReadScope,
) -> FileResponse:
    """owner-scoped 下载：路径由服务端 artifact_id 解析，下载名固定。"""
    path, download_name = await execution.resolve_artifact(current_user.id, task_id, artifact_id)
    media_type = (
        "text/markdown"
        if path.suffix == ".md"
        else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    return FileResponse(path, media_type=media_type, filename=download_name)


@router.get(
    "/{task_id}/references.bib",
    summary="下载参考文献（BibTeX）",
    response_class=Response,
)
async def download_references_bibtex(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: ArtifactsReadScope,
) -> Response:
    """把已持久化的参考文献导出为 BibTeX（Issue #4 M2，owner-scoped）。"""
    try:
        body, filename = await execution.export_references(current_user.id, task_id, fmt="bibtex")
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    return _reference_response(body, filename, "application/x-bibtex; charset=utf-8")


@router.get(
    "/{task_id}/references.ris",
    summary="下载参考文献（RIS）",
    response_class=Response,
)
async def download_references_ris(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: ArtifactsReadScope,
) -> Response:
    """把已持久化的参考文献导出为 RIS（Issue #4 M2，owner-scoped）。"""
    try:
        body, filename = await execution.export_references(current_user.id, task_id, fmt="ris")
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    return _reference_response(body, filename, "application/x-research-info-systems; charset=utf-8")


@router.get(
    "/{task_id}/export/provenance",
    summary="导出可审计溯源包（JSON / Markdown）",
    response_class=Response,
)
async def export_task_provenance(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: ArtifactsReadScope,
    format: Literal["markdown", "json"] = Query(default="markdown"),
) -> Response:
    """聚合已完成任务的检索/筛选/核验/论断溯源记录（Issue #74，owner-scoped）。"""
    try:
        body, filename = await execution.export_provenance(current_user.id, task_id, fmt=format)
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    media_type = (
        "application/json; charset=utf-8" if format == "json" else "text/markdown; charset=utf-8"
    )
    return _reference_response(body, filename, media_type)


@router.post(
    "/{task_id}/save-to-library",
    response_model=SaveTaskReferencesOut,
    status_code=status.HTTP_201_CREATED,
    summary="将任务参考文献一键沉淀入我的引用库（Issue #99）",
)
async def save_task_references_to_library(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: CurrentUserDep,
    db: Annotated[AsyncSession, Depends(get_db)],
    payload: SaveTaskReferencesRequest | None = None,
) -> SaveTaskReferencesOut:
    """读取已持久化的 `review_report.bibliography` 并批量写入当前用户引用库。

    - 复用 CSL 转换与 `ReferenceLibraryService.save()` 的四态回执（零 LLM、零迁移）；
    - 默认跳过撤稿条目，避免污染用户长期引用库；
    - owner-scoped：跨用户/不存在一律 404；无报告/全被拒 → 400 并说明原因。
    """
    req = payload or SaveTaskReferencesRequest()
    try:
        entries = await execution.get_task_bibliography(current_user.id, task_id)
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc

    if len(entries) > MAX_SAVE_ITEMS:
        raise HTTPException(
            status_code=400,
            detail=f"单次最多保存 {MAX_SAVE_ITEMS} 条（当前任务包含 {len(entries)} 条）",
        )

    csl_items: list[CslItem] = []
    pre_rejected: list[RejectedItemOut] = []
    skipped_retracted = 0

    for idx, entry in enumerate(entries, start=1):
        if req.exclude_retracted and _is_retracted_entry(entry):
            skipped_retracted += 1
            continue
        try:
            item = csl_item_from_bibliography_entry(entry)
        except ValidationException as exc:
            pre_rejected.append(
                RejectedItemOut(
                    ref_id=str(entry.get("ref_id") or f"entry-{idx}"),
                    title=str(entry.get("title") or ""),
                    reason=exc.message,
                )
            )
            continue
        if item is None:
            pre_rejected.append(
                RejectedItemOut(
                    ref_id=str(entry.get("ref_id") or f"entry-{idx}"),
                    title=str(entry.get("title") or ""),
                    reason="缺少标题，无法入库",
                )
            )
            continue
        csl_items.append(item)

    if not csl_items:
        if skipped_retracted and not pre_rejected:
            raise HTTPException(
                status_code=400,
                detail=f"全部 {skipped_retracted} 条参考文献均标记为已撤稿，已自动跳过",
            )
        reasons = "；".join(f"{r.title or r.ref_id}：{r.reason}" for r in pre_rejected)
        raise HTTPException(status_code=400, detail=f"全部条目都无法入库：{reasons}")

    service = ReferenceLibraryService(db)
    result = await service.save(current_user.id, csl_items)
    all_rejected = [
        *pre_rejected,
        *[
            RejectedItemOut(ref_id=r.ref_id, title=r.title, reason=r.reason)
            for r in result.rejected
        ],
    ]

    if result.created == 0 and result.skipped == 0 and result.merged == 0 and all_rejected:
        reasons = "；".join(f"{r.title or r.ref_id}：{r.reason}" for r in all_rejected)
        raise HTTPException(status_code=400, detail=f"全部条目都无法入库：{reasons}")

    return SaveTaskReferencesOut(
        created=result.created,
        skipped=result.skipped,
        merged=result.merged,
        skipped_retracted=skipped_retracted,
        rejected=all_rejected,
    )


@router.get(
    "/{task_id}/export/latex",
    summary="下载 Overleaf-ready LaTeX 工程包（Issue #106 Phase 1）",
    response_class=Response,
)
async def download_latex_bundle(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: ArtifactsReadScope,
    template: Annotated[
        Literal["generic_ctex", "ieee", "acl"],
        Query(description="内置模板：通用中文 / IEEE / ACL"),
    ] = "generic_ctex",
    include_provenance_appendix: Annotated[
        bool, Query(description="是否附带可审计溯源摘要附录")
    ] = False,
) -> Response:
    """把最终综述打包为 Overleaf 可直接编译的 zip（owner-scoped）。"""
    try:
        zip_bytes, filename = await execution.export_latex_bundle(
            current_user.id,
            task_id,
            template=template,
            include_provenance_appendix=include_provenance_appendix,
        )
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    quoted = quote(filename, safe="")
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={
            "Content-Disposition": (
                'attachment; filename="latex-bundle.zip"; ' f"filename*=UTF-8''{quoted}"
            )
        },
    )


@router.get(
    "/{task_id}/diagrams",
    response_model=SurveyDiagramsResponse,
    summary="声明式综述配图（Issue #106 Phase 2）",
)
async def get_survey_diagrams(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: ArtifactsReadScope,
) -> SurveyDiagramsResponse:
    """返回演进时间轴 / 证据热力图 / 方法分类树三张确定性配图（owner-scoped）。"""
    try:
        return await execution.get_survey_diagrams(current_user.id, task_id)
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


@router.get(
    "/{task_id}/idea-cards",
    response_model=IdeaCardsResponse,
    summary="选题构思卡片（Issue #85，读取缓存）",
)
async def get_task_idea_cards(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: ArtifactsReadScope,
) -> IdeaCardsResponse:
    """返回已缓存的选题构思卡片；尚未生成时返回空列表（owner-scoped）。"""
    try:
        return await execution.get_idea_cards(current_user.id, task_id)
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


@router.post(
    "/{task_id}/idea-cards",
    response_model=IdeaCardsResponse,
    summary="生成/重算选题构思卡片（Issue #85）",
)
async def generate_task_idea_cards(
    task_id: UUID,
    execution: ExecutionDep,
    current_user: ApiUserDep,
    _scope: ArtifactsReadScope,
    regenerate: Annotated[bool, Query(description="为 true 时忽略缓存重新生成")] = False,
) -> IdeaCardsResponse:
    """基于研究空白矩阵 / 抽取三元组 / 参考文献生成 3–5 张可追溯选题卡片。

    结果缓存进 ``review_report["idea_cards"]``；``regenerate=false`` 时缓存命中
    直接返回、不产生模型调用（owner-scoped + 仅 completed）。
    """
    try:
        return await execution.generate_or_get_idea_cards(
            current_user.id, task_id, regenerate=regenerate
        )
    except ValidationException as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


def _reference_response(body: str, filename: str, media_type: str) -> Response:
    """构造带附件头的文本响应（UTF-8，中文原样输出）。"""
    # RFC 5987：非 ASCII 文件名走 filename*，同时保留 ASCII 兜底
    quoted = quote(filename, safe="")
    return Response(
        content=body,
        media_type=media_type,
        headers={
            "Content-Disposition": f"attachment; filename=\"references\"; filename*=UTF-8''{quoted}"
        },
    )
