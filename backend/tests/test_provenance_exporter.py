"""可审计溯源包纯函数单测（Issue #74）。

覆盖方案 §5.1 四项：白名单脱敏、确定性指纹、Markdown 表格转义、旧任务平滑降级。
"""

from __future__ import annotations

import json
from datetime import UTC, datetime

from app.tools.literature.provenance_exporter import (
    _escape_md_cell,
    build_provenance_bundle,
    render_provenance_json,
    render_provenance_markdown,
)

CLAIM_CHECKS = [
    {
        "claim_id": "n9:c2",
        "sentence_text": "混合检索在 Recall@5 上未产生统计显著增益[E1]。",
        "cited_ref_ids": ["E1"],
        "verdict": "supported",
        "confidence": 0.93,
        "evidence_scope": "full_text",
        "evidence_quote": "前段 | 后段\n第二行",
        "rationale": "内部推理过程不应导出",
        "locator": {
            "page_start": 5,
            "page_end": 5,
            "section_title": "结果",
            "internal_path": "/app/internal/secret.json",
        },
    }
]

REVIEW_REPORT = {
    "final_markdown": "# 正文",
    "bibliography": [
        {
            "index": 1,
            "title": "Verified Paper",
            "verification_status": "verified",
            "quality_flags": [],
        },
        {
            "index": 2,
            "title": "Retracted Paper",
            "verification_status": "verified",
            "quality_flags": ["retracted"],
        },
        {"index": 3, "title": "Missing Paper", "verification_status": "not_found"},
    ],
    "stats": {
        "reference_verification": {
            "total": 3,
            "verified": 2,
            "not_found": 1,
            "retracted": 1,
            "traceback": "File /app/secret.py",
        }
    },
    "claim_checks": CLAIM_CHECKS,
    "claim_stats": {"total": 1, "supported": 1, "flagged": 0, "supported_rate": 1.0},
}


def _build(**overrides):
    params = {
        "task_id": "11111111-1111-1111-1111-111111111111",
        "title": "多智能体文献综述",
        "status": "completed",
        "workflow_preset": "literature_review",
        "model_snapshot": {
            "provider": "deepseek",
            "model": "deepseek-v4.1-flash",
            "temperature": 0.2,
            "api_key": "sk-secret-123",
            "credential_id": "cred-999",
            "traceback": "File /app/internal.py",
        },
        "started_at": datetime(2026, 12, 1, 10, 0, tzinfo=UTC),
        "completed_at": datetime(2026, 12, 1, 10, 2, 30, tzinfo=UTC),
        "used_tokens": 12400,
        "search_logs": [
            {
                "query": "multi-agent literature review",
                "sources": ["arxiv", "openalex"],
                "hits_total": 120,
                "hits_by_source": {"arxiv": 80, "openalex": 40},
                "hits_deduped": 80,
                "executed_at": datetime(2026, 12, 1, 10, 0, 5, tzinfo=UTC),
            }
        ],
        "screening_by_stage": {"title_abstract": 80, "fulltext": 20, "included": 10},
        "review_report": REVIEW_REPORT,
    }
    params.update(overrides)
    return build_provenance_bundle(**params)


class TestWhitelistRedaction:
    def test_sensitive_fields_never_leak(self) -> None:
        bundle = _build()
        payload = render_provenance_json(bundle)
        markdown = render_provenance_markdown(bundle)

        for secret in ("sk-secret-123", "cred-999", "traceback", "/app/internal"):
            assert secret not in payload
            assert secret not in markdown
        # 白名单内字段仍保留
        assert bundle.task.model_snapshot["provider"] == "deepseek"
        assert bundle.task.model_snapshot["temperature"] == 0.2

    def test_locator_extra_keys_are_dropped(self) -> None:
        bundle = _build()
        locator = bundle.claim_checks[0].locator or {}
        assert locator == {
            "page_start": 5,
            "page_end": 5,
            "section_title": "结果",
        }
        assert "internal_path" not in render_provenance_json(bundle)


class TestDeterministicFingerprint:
    def test_same_input_yields_same_fingerprint(self) -> None:
        first = _build()
        second = _build()
        assert first.content_sha256 == second.content_sha256
        assert len(first.content_sha256) == 64
        # exported_at 可以不同，但指纹不覆盖它
        assert first.exported_at != second.exported_at or first.exported_at
        # 内容变化必须改变指纹
        changed = _build(used_tokens=99999)
        assert changed.content_sha256 != first.content_sha256


class TestMarkdownEscaping:
    def test_escape_md_cell_handles_pipe_newline_and_truncation(self) -> None:
        assert _escape_md_cell("a|b\nc") == "a\\|b c"
        assert _escape_md_cell(None) == "—"
        assert _escape_md_cell("   ") == "—"
        truncated = _escape_md_cell("x" * 200, max_len=10)
        assert truncated.endswith("…") and len(truncated) == 10

    def test_claim_table_row_has_no_raw_newline_or_unescaped_pipe(self) -> None:
        markdown = render_provenance_markdown(_build())
        claim_lines = [line for line in markdown.splitlines() if "n9:c2" in line]
        assert claim_lines, "溯源表应包含该论断"
        for line in claim_lines:
            assert line.startswith("|")
            assert "\\|" in line
            assert "\n" not in line


class TestLegacyTaskDegradation:
    def test_old_task_without_audit_sections_degrades_to_partial(self) -> None:
        bundle = _build(
            search_logs=[],
            screening_by_stage={},
            review_report=None,
        )
        assert bundle.task.partial is True
        assert bundle.search_logs == []
        assert bundle.screening.total_records == 0
        assert bundle.reference_audit.available is False
        assert bundle.claim_checks == []
        assert bundle.claim_summary == {}

        payload = json.loads(render_provenance_json(bundle))
        assert payload["schema_version"] == "1.0"
        assert payload["task"]["status"] == "completed"
        assert payload["task"]["partial"] is True
        markdown = render_provenance_markdown(bundle)
        assert "旧版任务" in markdown
        assert "partial" in markdown

    def test_waiting_human_is_partial(self) -> None:
        bundle = _build(status="waiting_human")
        assert bundle.task.partial is True


class TestReferenceAudit:
    def test_counts_and_flagged_references(self) -> None:
        audit = _build().reference_audit
        assert audit.available is True
        assert audit.counts_by_status["verified"] == 2
        assert audit.counts_by_status["not_found"] == 1
        assert audit.counts_by_status["retracted"] == 1
        flagged_titles = [item["title"] for item in audit.flagged_references]
        assert "Retracted Paper" in flagged_titles
        assert "Missing Paper" in flagged_titles
        assert "Verified Paper" not in flagged_titles

    def test_all_verified_has_no_flagged_list(self) -> None:
        report = {
            "bibliography": [
                {"index": 1, "title": "A", "verification_status": "verified"},
            ],
            "stats": {"reference_verification": {"total": 1, "verified": 1}},
            "claim_checks": CLAIM_CHECKS,
        }
        bundle = _build(review_report=report)
        assert bundle.reference_audit.available is True
        assert bundle.reference_audit.flagged_references == []
