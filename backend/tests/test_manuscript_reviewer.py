"""草稿智能预审核心逻辑测试（Issue #87 主线 A）。"""

from __future__ import annotations

from typing import Any

import pytest

from app.tools.literature.manuscript_reviewer import (
    MAX_MANUSCRIPT_BYTES,
    ManuscriptReviewError,
    build_manuscript_review,
    extract_bibliography,
    parse_manuscript_bytes,
    render_review_markdown,
)
from app.tools.literature.models import ReferenceVerdict, ReferenceVerification

_CLEAN_MANUSCRIPT = """# 深度学习方法在关系抽取中的应用

## 1 引言

关系抽取是信息抽取的核心任务之一 [1]。基于预训练语言模型的方法显著提升了该任务的
F1 值，并在多个公开数据集上取得一致改进 [2]。

## 2 相关工作

已有研究从提示学习、数据增强与知识蒸馏三条路径改进了关系抽取 [1][2]。多篇工作
一致确认预训练语言模型是当前主流范式；分歧主要集中在标注数据的依赖程度与推理
成本上。

## 参考文献

[1] 张三, 李四. 预训练语言模型综述. 计算机学报, 2023.
[2] Smith J, Doe A. Relation extraction with pretrained models. ACL, 2022.
"""


class FakeLLM:
    """返回固定 JSON 的审稿人 LLM 替身。"""

    def __init__(self, content: str) -> None:
        self.content = content
        self.calls: list[Any] = []

    async def chat(self, messages: Any, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        return type("Response", (), {"content": self.content})()


class FailingLLM:
    async def chat(self, messages: Any, **kwargs: Any) -> Any:
        raise RuntimeError("gateway timeout")


class FakeVerifier:
    async def verify(self, candidate: Any) -> ReferenceVerification:
        return ReferenceVerification(
            reference_key=candidate.key,
            title=candidate.title,
            verdict=ReferenceVerdict.METADATA_MISMATCH,
            reason="标题与外部源相似度不足",
        )


def test_parse_markdown_bytes() -> None:
    text, doc_type = parse_manuscript_bytes(
        data=_CLEAN_MANUSCRIPT.encode("utf-8"), filename="draft.md"
    )
    assert "关系抽取" in text
    assert doc_type


def test_parse_rejects_unsupported_suffix() -> None:
    with pytest.raises(ManuscriptReviewError, match="不支持的文件类型"):
        parse_manuscript_bytes(data=b"hello", filename="draft.exe")


def test_parse_rejects_too_large_file() -> None:
    with pytest.raises(ManuscriptReviewError, match="10MB"):
        parse_manuscript_bytes(data=b"a" * (MAX_MANUSCRIPT_BYTES + 1), filename="draft.md")


def test_extract_bibliography_splits_body_and_entries() -> None:
    bibliography, body = extract_bibliography(_CLEAN_MANUSCRIPT)
    assert [entry["index"] for entry in bibliography] == [1, 2]
    assert "关系抽取" in body
    assert "Smith J" not in body


@pytest.mark.asyncio
async def test_missing_reference_is_critical_finding() -> None:
    manuscript = _CLEAN_MANUSCRIPT.replace("[2] Smith J", "")
    report = await build_manuscript_review(
        filename="draft.md",
        data=manuscript.encode("utf-8"),
        verify_references=False,
        llm=None,
    )
    categories = {finding.category for finding in report.findings}
    assert "citation" in categories
    assert report.counts_by_severity["critical"] >= 1
    assert report.overall_readiness == "major_revision"


@pytest.mark.asyncio
async def test_laundry_list_writing_finding() -> None:
    laundry = "".join(
        f"作者甲（{2018 + index}）研究了关系抽取任务的方法{index}。" for index in range(5)
    )
    manuscript = f"# 草稿\n\n## 相关工作\n\n{laundry}\n"
    report = await build_manuscript_review(
        filename="draft.md",
        data=manuscript.encode("utf-8"),
        verify_references=False,
        llm=None,
    )
    assert any(finding.category == "writing_quality" for finding in report.findings)
    assert report.llm_degraded is True


@pytest.mark.asyncio
async def test_reference_verification_findings() -> None:
    report = await build_manuscript_review(
        filename="draft.md",
        data=_CLEAN_MANUSCRIPT.encode("utf-8"),
        verify_references=True,
        llm=None,
        verifier=FakeVerifier(),
    )
    assert report.reference_audit_summary["available"] is True
    assert report.reference_audit_summary["metadata_mismatch"] == 2
    assert any(finding.source == "reference_verifier" for finding in report.findings)


@pytest.mark.asyncio
async def test_llm_failure_degrades_to_deterministic_result() -> None:
    report = await build_manuscript_review(
        filename="draft.md",
        data=_CLEAN_MANUSCRIPT.encode("utf-8"),
        verify_references=False,
        llm=FailingLLM(),
    )
    assert report.llm_degraded is True
    assert report.review_id.startswith("MR-")
    assert report.reference_audit_summary["available"] is False


@pytest.mark.asyncio
async def test_llm_findings_are_merged_and_sorted() -> None:
    payload = """```json
{"summary": "整体结构完整，但方法对比不足。",
 "overall_readiness": "minor_revision",
 "findings": [
   {"severity": "minor", "category": "structure", "location": "2 相关工作",
    "issue": "缺少横向对比表", "suggestion": "补一张方法对比表"},
   {"severity": "major", "category": "methodology", "location": "3 方法",
    "issue": "实验设置未说明随机种子", "suggestion": "补充可复现性信息"}
 ],
 "revision_checklist": ["补充随机种子", "补横向对比表"]}
```"""
    report = await build_manuscript_review(
        filename="draft.md",
        data=_CLEAN_MANUSCRIPT.encode("utf-8"),
        verify_references=False,
        llm=FakeLLM(payload),
    )
    assert report.llm_degraded is False
    assert [finding.severity for finding in report.findings] == sorted(
        (finding.severity for finding in report.findings),
        key=lambda value: {"critical": 0}.get(value, 1 if value == "major" else 2),
    )
    assert report.revision_checklist == ["补充随机种子", "补横向对比表"]
    assert report.overall_readiness == "minor_revision"


@pytest.mark.asyncio
async def test_render_markdown_escapes_pipe_and_lists_findings() -> None:
    report = await build_manuscript_review(
        filename="draft.md",
        data=_CLEAN_MANUSCRIPT.encode("utf-8"),
        verify_references=False,
        llm=FakeLLM(
            '{"summary": "ok", "overall_readiness": "ready", '
            '"findings": [{"severity": "minor", "category": "structure", '
            '"location": "表格", "issue": "单元格含 | 竖线", '
            '"suggestion": "转义 | 竖线"}], "revision_checklist": []}'
        ),
    )
    markdown = render_review_markdown(report)
    assert "# 草稿预审报告" in markdown
    assert "分级修改意见" in markdown
    assert "\\\\|" in markdown or "\\|" in markdown
