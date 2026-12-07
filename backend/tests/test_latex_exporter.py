"""LaTeX 工程包直出（Issue #106 Phase 1）单元测试。

覆盖方案 §4.1 门禁：
- 特殊字符转义与 TeX 危险原语防注入；
- 正文 ``[1]`` / ``[2, 3]`` / ``[1-3]`` 与 ``references.bib`` 键一一对应；
- Markdown 三线表 → booktabs；
- 三套模板 zip 完整非空；
- 可选溯源附录与图片目录。
"""

from __future__ import annotations

import io
import re
import zipfile
from typing import Any

from app.tools.literature.latex_exporter import (
    LatexExportOptions,
    build_latex_bundle,
)

BIBLIOGRAPHY: list[dict[str, Any]] = [
    {
        "index": 1,
        "title": "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks",
        "authors": ["Patrick Lewis"],
        "year": 2020,
        "source_id": "ref-react",
    },
    {
        "index": 2,
        "title": "Autonomous Agents with Multi-Agent Collaboration",
        "authors": ["张三"],
        "year": 2023,
        "source_url": "https://doi.org/10.1234/agents.2023.001",
    },
    {
        "index": 3,
        "title": "引用真实性核验方法研究",
        "authors": ["李四"],
        "year": 2024,
    },
]


def _unzip(bundle: Any) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(bundle.zip_bytes)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def _bib_keys(references_bib: bytes) -> set[str]:
    return set(re.findall(r"@\w+\{([^,]+),", references_bib.decode("utf-8")))


def test_bundle_contains_expected_files() -> None:
    bundle = build_latex_bundle(
        title="测试综述",
        markdown="## 引言\n\n这是一段正文。",
        bibliography=BIBLIOGRAPHY,
        stem="demo",
    )

    files = _unzip(bundle)
    assert {"main.tex", "references.bib", "README.txt"} <= set(files)
    assert bundle.filename == "demo-latex-generic_ctex.zip"
    assert bundle.manifest.citation_count == 3
    assert bundle.manifest.compile_engine == "xelatex"
    assert files["references.bib"].strip()


def test_citation_markers_map_to_bib_keys() -> None:
    markdown = "综述[1]与[2, 3]以及区间[1-3]。"
    bundle = build_latex_bundle(title="T", markdown=markdown, bibliography=BIBLIOGRAPHY)
    files = _unzip(bundle)

    main_tex = files["main.tex"].decode("utf-8")
    keys = _bib_keys(files["references.bib"])
    cited = set(re.findall(r"\\cite\{([^}]+)\}", main_tex))
    cited_keys = {key.strip() for group in cited for key in group.split(",")}

    assert cited_keys
    assert cited_keys <= keys, f"正文引用了不存在的键：{cited_keys - keys}"
    assert "[1]" not in main_tex
    assert "[2, 3]" not in main_tex


def test_special_characters_escaped() -> None:
    markdown = (
        "## 结果 & 讨论\n\n命中率 100%，变量 x_1 与 #标签 费用 $5，含 {集合}、~、^ 与反斜杠 \\。"
    )
    bundle = build_latex_bundle(title="A & B", markdown=markdown, bibliography=BIBLIOGRAPHY)
    main_tex = _unzip(bundle)["main.tex"].decode("utf-8")

    assert r"\&" in main_tex
    assert r"\%" in main_tex
    assert r"\_" in main_tex
    assert r"\#" in main_tex
    assert r"\$" in main_tex
    assert r"\{" in main_tex and r"\}" in main_tex
    assert r"\textbackslash{}" in main_tex
    assert r"\title{A \& B}" in main_tex


def test_dangerous_tex_primitives_are_escaped() -> None:
    markdown = (
        "## 安全\n\n尝试 \\write18{rm -rf /} 与 \\input{/etc/passwd}，"
        "以及 \\immediate\\openout 与 \\catcode。"
    )
    bundle = build_latex_bundle(title="T", markdown=markdown, bibliography=BIBLIOGRAPHY)
    main_tex = _unzip(bundle)["main.tex"].decode("utf-8")

    assert r"\write18{" not in main_tex
    assert r"\input{/etc/passwd}" not in main_tex
    assert r"\textbackslash{}write18" in main_tex
    assert any("危险原语" in warning for warning in bundle.warnings)


def test_markdown_table_becomes_booktabs() -> None:
    markdown = "| 方法 | 指标 |\n| --- | --- |\n| RAG | 0.81 |\n| 多智能体 | 0.92 |"
    bundle = build_latex_bundle(title="T", markdown=markdown, bibliography=BIBLIOGRAPHY)
    main_tex = _unzip(bundle)["main.tex"].decode("utf-8")

    assert r"\begin{table}" in main_tex
    assert r"\toprule" in main_tex
    assert r"\midrule" in main_tex
    assert r"\bottomrule" in main_tex
    assert r"\textbf{方法}" in main_tex
    assert "RAG & 0.81" in main_tex


def test_three_templates_produce_complete_bundles() -> None:
    for template, expected_class, engine in (
        ("generic_ctex", r"\documentclass[11pt,a4paper]{article}", "xelatex"),
        ("ieee", r"\documentclass[conference]{IEEEtran}", "pdflatex"),
        ("acl", r"\documentclass[11pt,twocolumn]{article}", "pdflatex"),
    ):
        bundle = build_latex_bundle(
            title="T",
            markdown="## 引言\n\n正文。",
            bibliography=BIBLIOGRAPHY,
            options=LatexExportOptions(template=template),  # type: ignore[arg-type]
        )
        files = _unzip(bundle)
        main_tex = files["main.tex"].decode("utf-8")
        assert expected_class in main_tex
        assert bundle.manifest.compile_engine == engine
        assert bundle.manifest.template == template
        assert files["references.bib"].strip()


def test_unknown_citation_is_kept_with_warning() -> None:
    bundle = build_latex_bundle(
        title="T",
        markdown="综述[99]。",
        bibliography=BIBLIOGRAPHY,
    )
    main_tex = _unzip(bundle)["main.tex"].decode("utf-8")

    assert "[99]" in main_tex
    assert any("99" in warning for warning in bundle.warnings)


def test_empty_bibliography_still_builds() -> None:
    bundle = build_latex_bundle(title="T", markdown="## 正文\n\n内容。", bibliography=[])
    files = _unzip(bundle)

    assert bundle.manifest.citation_count == 0
    assert "未检索到可导出的参考文献" in files["references.bib"].decode("utf-8")
    assert files["main.tex"]


def test_provenance_appendix_optional() -> None:
    report = {
        "stats": {
            "reference_verification": {
                "verified": 2,
                "metadata_mismatch": 1,
                "not_found": 0,
                "unverified": 0,
            }
        },
        "claim_stats": {"total": 3, "supported": 2},
    }
    bundle = build_latex_bundle(
        title="T",
        markdown="## 正文\n\n内容。",
        bibliography=BIBLIOGRAPHY,
        options=LatexExportOptions(include_provenance_appendix=True),
        review_report=report,
    )
    main_tex = _unzip(bundle)["main.tex"].decode("utf-8")

    assert "可审计溯源摘要" in main_tex
    assert "书目已核验 & 2" in main_tex
    assert "论断核验总数 & 3" in main_tex


def test_figures_are_packaged() -> None:
    bundle = build_latex_bundle(
        title="T",
        markdown="## 正文\n\n内容。",
        bibliography=BIBLIOGRAPHY,
        figures=[("fig-1.png", b"\x89PNG\r\n")],
    )
    files = _unzip(bundle)

    assert "figures/fig-1.png" in files
    assert bundle.manifest.figure_files == ["figures/fig-1.png"]
