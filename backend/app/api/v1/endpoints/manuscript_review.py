"""草稿智能预审 API（Issue #87 主线 A）。

无状态端点：上传草稿 → 返回结构化审稿报告（JSON）或 Markdown 修改清单。
零数据库迁移、零后台任务，便于先作为独立工作台落地。
"""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile

from app.api.deps import get_current_user_or_api_key
from app.db.models.user import User
from app.tools.literature.manuscript_reviewer import (
    ManuscriptReviewError,
    ManuscriptReviewReport,
    build_manuscript_review,
    render_review_markdown,
)

router = APIRouter(prefix="/manuscript", tags=["manuscript"])

ApiUserDep = Annotated[User, Depends(get_current_user_or_api_key)]


@router.post("/review", summary="草稿智能预审与分级修改计划")
async def review_manuscript(
    current_user: ApiUserDep,
    file: Annotated[UploadFile, File(description="草稿文件（.docx/.pdf/.md/.txt，≤10MB）")],
    verify_references: Annotated[bool, Form()] = True,
    focus: Annotated[Literal["general", "thesis", "journal"], Form()] = "general",
    format: Annotated[Literal["json", "markdown"], Query()] = "json",
) -> Any:
    """上传草稿并返回分级审稿报告；`format=markdown` 时直接下载修改清单。

    处理链路：文档解析 → 确定性审计（写作质检/引用一致性）→ 四态书目核验
    → 审稿人 LLM 分级诊断（失败平滑降级）→ 汇总。
    """
    del current_user  # 鉴权依赖已校验；预审本身无用户数据读写
    data = await file.read()
    filename = file.filename or "manuscript.md"
    try:
        report = await build_manuscript_review(
            filename=filename,
            data=data,
            verify_references=verify_references,
            focus=focus,
        )
    except ManuscriptReviewError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc

    if format == "markdown":
        markdown = render_review_markdown(report)
        download_name = f"{Path(filename).stem}-review.md"
        return Response(
            content=markdown.encode("utf-8"),
            media_type="text/markdown; charset=utf-8",
            headers={
                "Content-Disposition": (
                    'attachment; filename="review.md"; '
                    f"filename*=UTF-8''{quote(download_name, safe='')}"
                )
            },
        )
    return report


__all__ = ["ManuscriptReviewReport", "router"]
