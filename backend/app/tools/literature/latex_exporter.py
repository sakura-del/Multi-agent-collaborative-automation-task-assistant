"""LaTeX 工程包直出（Issue #106 Phase 1）。

把已完成的综述任务打包为 Overleaf 可直接编译的 zip：

    main.tex + references.bib + figures/ + README.txt

设计约束（Issue #106 方案 §2）：

- **纯确定性转换**：零 LLM 成本、零数据库迁移；不执行任何用户代码。
- **书目键复用**既有 CSL 导出实现（`to_bibtex` / `_citation_keys`），保证正文
  ``\\cite{...}`` 与 ``references.bib`` 的键空间 100% 一致。
- **安全防注入**：用户文本里的 TeX 危险原语（``\\write18`` / ``\\input{/...``
  等）一律转义为纯文本，不进入导出的 main.tex。
- **容错**：未知引用编号保留原文并记录 warning，绝不能因单条脏数据让导出崩溃。
"""

from __future__ import annotations

import io
import re
import zipfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.tools.csl.exporters import _citation_keys, to_bibtex
from app.tools.csl.models import CslItem, csl_item_from_bibliography_entry
from app.tools.literature.exporter import normalize_bibliography_entries

LatexTemplate = Literal["generic_ctex", "ieee", "acl"]
CompileEngine = Literal["xelatex", "pdflatex"]

#: 三套内置模板 → (编译引擎, 预置说明)。
_TEMPLATE_SPECS: dict[str, tuple[CompileEngine, str]] = {
    "generic_ctex": ("xelatex", "通用中文（ctex + booktabs，XeLaTeX 编译）"),
    "ieee": ("pdflatex", "IEEE 会议双栏（IEEEtran，pdfLaTeX 编译）"),
    "acl": ("pdflatex", "ACL 会议双栏（article + natbib，pdfLaTeX 编译）"),
}

_LATEX_ESCAPES: dict[str, str] = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}

#: 需要显式警告的 TeX 危险原语（转义后已是纯文本，仅提示用户）。
_DANGEROUS_TEX_PATTERNS = (
    re.compile(r"\\write18"),
    re.compile(r"\\input\s*\{"),
    re.compile(r"\\include\s*\{"),
    re.compile(r"\\immediate\b"),
    re.compile(r"\\openout\b"),
    re.compile(r"\\catcode\b"),
)

_CITATION_TOKEN_RE = re.compile(r"\[([^\[\]\n]+)\]")
_CITATION_BODY_RE = re.compile(r"^\s*E?\d+(?:\s*[-–,]\s*E?\d+)*\s*$")
_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*$")
_TABLE_SEPARATOR_RE = re.compile(r"^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$")
_LIST_ITEM_RE = re.compile(r"^\s*[-*]\s+(.+)$")
_ORDERED_ITEM_RE = re.compile(r"^\s*\d+[.)]\s+(.+)$")
_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\(([^)]+)\)")
_LINK_RE = re.compile(r"\[([^\]]+)\]\(([^)]+)\)")


class LatexExportOptions(BaseModel):
    """LaTeX 导出选项（强契约：未知字段直接 422）。"""

    model_config = ConfigDict(extra="forbid")

    template: LatexTemplate = "generic_ctex"
    #: 是否把 #74 同款可审计溯源摘要作为附录附上（直接读 review_report，不依赖 #74 分支）。
    include_provenance_appendix: bool = False
    include_figures: bool = True


class LatexBundleManifest(BaseModel):
    """zip 清单：告诉调用方包里有什么、用什么引擎编译。"""

    model_config = ConfigDict(extra="forbid")

    template: str
    main_tex: str = "main.tex"
    bib_file: str = "references.bib"
    citation_count: int
    figure_files: list[str] = Field(default_factory=list)
    compile_engine: CompileEngine


@dataclass(slots=True)
class LatexBundle:
    """内存中的 LaTeX 工程包（不落盘，避免临时文件残留）。"""

    zip_bytes: bytes
    filename: str
    manifest: LatexBundleManifest
    warnings: list[str] = field(default_factory=list)


def build_latex_bundle(
    *,
    title: str,
    markdown: str,
    bibliography: Sequence[Mapping[str, Any]],
    options: LatexExportOptions | None = None,
    review_report: Mapping[str, Any] | None = None,
    figures: Sequence[tuple[str, bytes]] | None = None,
    stem: str = "literature",
) -> LatexBundle:
    """把最终 Markdown + 书目转换为 Overleaf-ready zip。

    Args:
        title: 论文题目（写入 ``\\title{}``）。
        markdown: ``review_report.final_markdown``。
        bibliography: ``review_report.bibliography``（reviewer 产出的扁平条目）。
        options: 导出选项。
        review_report: 完整报告；仅在 ``include_provenance_appendix`` 时读取统计。
        figures: 可选 ``(filename, bytes)`` 列表；写入 ``figures/`` 目录。
        stem: 下载文件名前缀（由服务层做安全化）。
    """
    resolved = options or LatexExportOptions()
    warnings: list[str] = []
    _warn_dangerous_tex(markdown, warnings)

    items, key_by_index = _prepare_bibliography(bibliography, warnings)
    body = _markdown_to_latex(
        markdown,
        key_by_index=key_by_index,
        warnings=warnings,
        include_figures=resolved.include_figures,
    )
    if resolved.include_provenance_appendix:
        appendix = _render_provenance_appendix(review_report or {})
        if appendix:
            body = f"{body}\n\n{appendix}"

    main_tex = _render_main_tex(
        title=title,
        body=body,
        template=resolved.template,
        citation_count=len(items),
    )
    bib_text = to_bibtex(items) if items else "% 未检索到可导出的参考文献\n"

    figure_files: list[str] = []
    figure_payloads: dict[str, bytes] = {}
    for name, content in figures or []:
        safe_name = _safe_figure_name(name)
        if not safe_name:
            warnings.append(f"忽略非法图片文件名：{name}")
            continue
        figure_files.append(f"figures/{safe_name}")
        figure_payloads[f"figures/{safe_name}"] = content

    manifest = LatexBundleManifest(
        template=resolved.template,
        citation_count=len(items),
        figure_files=figure_files,
        compile_engine=_TEMPLATE_SPECS[resolved.template][0],
    )
    zip_bytes = _zip_bundle(
        main_tex=main_tex,
        bib_text=bib_text,
        readme=_render_readme(title, manifest),
        figures=figure_payloads,
    )
    return LatexBundle(
        zip_bytes=zip_bytes,
        filename=f"{stem}-latex-{resolved.template}.zip",
        manifest=manifest,
        warnings=warnings,
    )


# ===== 书目与引用映射 =====


def _prepare_bibliography(
    bibliography: Sequence[Mapping[str, Any]],
    warnings: list[str],
) -> tuple[list[CslItem], dict[int, str]]:
    """归并书目并建立「正文旧编号 → BibTeX 键」映射。

    返回 ``(CslItem 列表, 旧编号 → 键)``；键与 ``to_bibtex`` 完全同源。
    """
    normalized, index_remap = normalize_bibliography_entries(list(bibliography))
    items: list[CslItem] = []
    new_index_by_position: dict[int, int] = {}
    for position, entry in enumerate(normalized, start=1):
        try:
            item = csl_item_from_bibliography_entry(entry)
        except Exception as exc:
            # 单条脏数据不应中断整个导出
            warnings.append(f"第 {position} 条书目无法解析，已跳过：{exc}")
            continue
        if item is None:
            warnings.append(f"第 {position} 条书目缺少标题，已跳过")
            continue
        new_index_by_position[position - 1] = len(items)
        items.append(item)

    keys = _citation_keys(items)
    key_by_new_index: dict[int, str] = {}
    for pos, key in enumerate(keys):
        key_by_new_index[pos] = key

    key_by_old_index: dict[int, str] = {}
    for old_index, new_index in index_remap.items():
        item_pos = new_index - 1
        resolved_key = (
            key_by_new_index.get(item_pos) if item_pos in new_index_by_position.values() else None
        )
        if resolved_key is None:
            continue
        key_by_old_index[int(old_index)] = resolved_key
    return items, key_by_old_index


def _render_main_tex(*, title: str, body: str, template: LatexTemplate, citation_count: int) -> str:
    """拼装完整 main.tex（含模板预置与参考文献）。"""
    escaped_title = _escape_latex(_strip_markdown_noise(title))
    eng, description = _TEMPLATE_SPECS[template]
    preamble = _PREAMBLES[template]
    bibliography_style = _BIBLIOGRAPHY_STYLES[template]
    header = (
        f"% {description}；由 VeriPaper 自动生成（Issue #106）\n"
        f"% 引用条目：{citation_count}；编译引擎：{eng}\n"
        f"{preamble}\n\n"
        f"\\title{{{escaped_title}}}\n"
        "\\author{VeriPaper}\n"
        "\\date{\\today}\n\n"
        "\\begin{document}\n"
        "\\maketitle\n\n"
    )
    footer = (
        "\n\n"
        f"\\bibliographystyle{{{bibliography_style}}}\n"
        "\\bibliography{references}\n\n"
        "\\end{document}\n"
    )
    return header + body.strip() + footer


_PREAMBLES: dict[str, str] = {
    "generic_ctex": "\n".join(
        (
            r"\documentclass[11pt,a4paper]{article}",
            r"\usepackage[UTF8]{ctex}",
            r"\usepackage{booktabs}",
            r"\usepackage{graphicx}",
            r"\usepackage{hyperref}",
            r"\usepackage[margin=2.5cm]{geometry}",
        )
    ),
    "ieee": "\n".join(
        (
            r"\documentclass[conference]{IEEEtran}",
            r"\usepackage{cite}",
            r"\usepackage{booktabs}",
            r"\usepackage{graphicx}",
            r"\usepackage{hyperref}",
        )
    ),
    "acl": "\n".join(
        (
            r"\documentclass[11pt,twocolumn]{article}",
            r"\usepackage[T1]{fontenc}",
            r"\usepackage{times}",
            r"\usepackage{natbib}",
            r"\usepackage{booktabs}",
            r"\usepackage{graphicx}",
            r"\usepackage[margin=2.5cm]{geometry}",
            r"\usepackage{hyperref}",
        )
    ),
}

_BIBLIOGRAPHY_STYLES: dict[str, str] = {
    "generic_ctex": "unsrt",
    "ieee": "IEEEtran",
    "acl": "plainnat",
}


def _zip_bundle(
    *,
    main_tex: str,
    bib_text: str,
    readme: str,
    figures: Mapping[str, bytes],
) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("main.tex", main_tex)
        archive.writestr("references.bib", bib_text)
        archive.writestr("README.txt", readme)
        for name, content in figures.items():
            archive.writestr(name, content)
    return buffer.getvalue()


def _render_readme(title: str, manifest: LatexBundleManifest) -> str:
    style = _BIBLIOGRAPHY_STYLES.get(manifest.template, "unsrt")
    return "\n".join(
        (
            "VeriPaper LaTeX 工程包",
            "========================",
            "",
            f"论文题目：{title}",
            f"模板：{manifest.template}",
            f"编译引擎：{manifest.compile_engine}",
            f"参考文献条目：{manifest.citation_count}",
            "",
            "使用方法：",
            "1. 把本目录整体上传到 Overleaf（New Project → Upload Project）。",
            "2. 将编译器切换为 " + manifest.compile_engine + "。",
            "3. 依次编译（或直接点击 Recompile，Overleaf 会自动跑 BibTeX）：",
            f"   {manifest.compile_engine} main",
            "   bibtex main",
            f"   {manifest.compile_engine} main",
            f"   {manifest.compile_engine} main",
            "",
            "说明：",
            f"- 参考文献样式：{style}；如需中文国标可自行改为 gbt7714（需 TeX 发行版含该宏包）。",
            "- figures/ 目录仅在任务已生成图表时出现；未生成时正文不含图片引用。",
            "- 本包由程序确定性生成，未执行任何用户代码。",
            "",
        )
    )


# ===== Markdown → LaTeX =====


def _markdown_to_latex(
    markdown: str,
    *,
    key_by_index: Mapping[int, str],
    warnings: list[str],
    include_figures: bool,
) -> str:
    """确定性 Markdown → LaTeX 正文转换（标题/列表/表格/代码/引用）。"""
    lines = markdown.replace("\r\n", "\n").split("\n")
    output: list[str] = []
    paragraph: list[str] = []
    first_h1_seen = False
    image_warned = False

    def flush_paragraph() -> None:
        if not paragraph:
            return
        text = " ".join(part.strip() for part in paragraph if part.strip())
        paragraph.clear()
        if text:
            output.append(_inline_to_latex(text, key_by_index, warnings))

    index = 0
    while index < len(lines):
        raw = lines[index]
        stripped = raw.strip()

        if stripped.startswith("```"):
            flush_paragraph()
            index += 1
            fence: list[str] = []
            while index < len(lines) and not lines[index].strip().startswith("```"):
                fence.append(lines[index])
                index += 1
            index += 1  # 跳过收尾 ```
            content = "\n".join(fence).replace(
                "\\end{verbatim}", r"\textbackslash{}end\{verbatim\}"
            )
            output.append("\\begin{verbatim}\n" + content + "\n\\end{verbatim}")
            continue

        heading = _HEADING_RE.match(stripped)
        if heading:
            flush_paragraph()
            level = len(heading.group(1))
            heading_text = _inline_to_latex(heading.group(2), key_by_index, warnings)
            if level == 1 and not first_h1_seen:
                first_h1_seen = True  # 首个 H1 由 \title 承载
            elif level == 1:
                output.append(f"\\section*{{{heading_text}}}")
            elif level == 2:
                output.append(f"\\section{{{heading_text}}}")
            elif level == 3:
                output.append(f"\\subsection{{{heading_text}}}")
            else:
                output.append(f"\\subsubsection{{{heading_text}}}")
            index += 1
            continue

        if stripped.startswith("|") and _is_table_start(lines, index):
            flush_paragraph()
            rendered, index = _consume_table(lines, index, key_by_index, warnings)
            output.append(rendered)
            continue

        bullet = _LIST_ITEM_RE.match(stripped)
        if bullet:
            flush_paragraph()
            items: list[str] = [bullet.group(1)]
            index += 1
            while index < len(lines):
                match = _LIST_ITEM_RE.match(lines[index].strip())
                if not match:
                    break
                items.append(match.group(1))
                index += 1
            body = "\n".join(
                f"  \\item {_inline_to_latex(item, key_by_index, warnings)}" for item in items
            )
            output.append("\\begin{itemize}\n" + body + "\n\\end{itemize}")
            continue

        ordered = _ORDERED_ITEM_RE.match(stripped)
        if ordered:
            flush_paragraph()
            ordered_items: list[str] = [ordered.group(1)]
            index += 1
            while index < len(lines):
                match = _ORDERED_ITEM_RE.match(lines[index].strip())
                if not match:
                    break
                ordered_items.append(match.group(1))
                index += 1
            body = "\n".join(
                f"  \\item {_inline_to_latex(item, key_by_index, warnings)}"
                for item in ordered_items
            )
            output.append("\\begin{enumerate}\n" + body + "\n\\end{enumerate}")
            continue

        if stripped.startswith(">"):
            flush_paragraph()
            quoted: list[str] = []
            while index < len(lines) and lines[index].strip().startswith(">"):
                quoted.append(lines[index].strip().lstrip(">").strip())
                index += 1
            inner = " ".join(part for part in quoted if part)
            output.append(
                "\\begin{quote}\n"
                + _inline_to_latex(inner, key_by_index, warnings)
                + "\n\\end{quote}"
            )
            continue

        image_match = _IMAGE_RE.search(stripped)
        if image_match and stripped.startswith("!["):
            flush_paragraph()
            if include_figures and not image_warned:
                warnings.append(
                    "任务未提供可打包的图片资产，已跳过 Markdown 图片引用（可在后续版本用图表导出补齐）"
                )
                image_warned = True
            index += 1
            continue

        if stripped in {"---", "***", "___"}:
            flush_paragraph()
            index += 1
            continue

        if not stripped:
            flush_paragraph()
        else:
            paragraph.append(raw)
        index += 1

    flush_paragraph()
    return "\n\n".join(block for block in output if block.strip())


def _is_table_start(lines: Sequence[str], index: int) -> bool:
    if index + 1 >= len(lines):
        return False
    return bool(_TABLE_SEPARATOR_RE.match(lines[index + 1].strip()))


def _consume_table(
    lines: Sequence[str],
    index: int,
    key_by_index: Mapping[int, str],
    warnings: list[str],
) -> tuple[str, int]:
    header = _split_table_row(lines[index])
    index += 2  # 表头 + 分隔行
    rows: list[list[str]] = []
    while index < len(lines) and lines[index].strip().startswith("|"):
        rows.append(_split_table_row(lines[index]))
        index += 1
    columns = max(1, len(header))
    header_cells = [
        f"\\textbf{{{_inline_to_latex(cell, key_by_index, warnings)}}}" for cell in header
    ]
    header_cells += [""] * (columns - len(header_cells))
    body_lines = [" & ".join(header_cells) + r" \\", "\\midrule"]
    for row in rows:
        cells = [_inline_to_latex(cell, key_by_index, warnings) for cell in row]
        cells += [""] * (columns - len(cells))
        body_lines.append(" & ".join(cells[:columns]) + r" \\")
    spec = "l" * columns
    rendered = (
        "\\begin{table}[htbp]\n\\centering\n"
        f"\\begin{{tabular}}{{{spec}}}\n\\toprule\n"
        + "\n".join(body_lines)
        + "\n\\bottomrule\n\\end{tabular}\n\\end{table}"
    )
    return rendered, index


def _split_table_row(line: str) -> list[str]:
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return [cell.strip() for cell in stripped.split("|")]


# ===== 行内转换 =====


def _inline_to_latex(
    text: str,
    key_by_index: Mapping[int, str],
    warnings: list[str],
) -> str:
    """处理行内 Markdown：链接、行内代码、粗体/斜体、数学、引用。"""
    if not text:
        return ""
    output: list[str] = []
    cursor = 0
    pattern = re.compile(
        r"\[([^\]\n]+)\]\(([^)\n]+)\)"  # 链接
        r"|(`[^`\n]+`)"  # 行内代码
        r"|(\$[^$\n]+\$)"  # 行内数学（原样透传）
        r"|(\*\*[^*\n]+\*\*)"  # 粗体
        r"|(?<!\*)(\*[^*\n]+\*)(?!\*)"  # 斜体
        r"|(\[[^\[\]\n]+\])"  # 引用或普通方括号
    )
    for match in pattern.finditer(text):
        output.append(_escape_latex(text[cursor : match.start()]))
        cursor = match.end()
        link_label, link_url, code, math, bold, italic, bracket = match.groups()
        if link_label is not None:
            label = _inline_to_latex(link_label, key_by_index, warnings)
            url = _escape_latex(link_url.strip())
            output.append(f"{label}（{url}）" if url else label)
        elif code is not None:
            output.append(f"\\texttt{{{_escape_latex(code[1:-1])}}}")
        elif math is not None:
            output.append(math)
        elif bold is not None:
            output.append(f"\\textbf{{{_inline_to_latex(bold[2:-2], key_by_index, warnings)}}}")
        elif italic is not None:
            output.append(f"\\emph{{{_inline_to_latex(italic[1:-1], key_by_index, warnings)}}}")
        else:
            assert bracket is not None
            output.append(_render_bracket(bracket, key_by_index, warnings))
    output.append(_escape_latex(text[cursor:]))
    return "".join(output)


def _render_bracket(token: str, key_by_index: Mapping[int, str], warnings: list[str]) -> str:
    inner = token[1:-1]
    if not _CITATION_BODY_RE.match(inner):
        return _escape_latex(token)
    numbers = _expand_citation_numbers(inner)
    keys: list[str] = []
    for number in numbers:
        key = key_by_index.get(number)
        if key is None:
            warnings.append(f"引用编号 [{token[1:-1]}] 未找到对应文献，已保留原文")
            return _escape_latex(token)
        keys.append(key)
    unique_keys = list(dict.fromkeys(keys))
    return "\\cite{" + ",".join(unique_keys) + "}"


def _expand_citation_numbers(inner: str) -> list[int]:
    numbers: list[int] = []
    for part in inner.split(","):
        cleaned = part.strip().lstrip("E").strip()
        range_match = re.fullmatch(r"(\d+)\s*[-–]\s*(\d+)", cleaned)
        if range_match:
            start, end = int(range_match.group(1)), int(range_match.group(2))
            if start <= end and end - start <= 50:
                numbers.extend(range(start, end + 1))
                continue
        single = re.fullmatch(r"\d+", cleaned)
        if single:
            numbers.append(int(cleaned))
    return numbers


def _escape_latex(text: str) -> str:
    return "".join(_LATEX_ESCAPES.get(char, char) for char in text)


def _strip_markdown_noise(text: str) -> str:
    """题目里的 Markdown 装饰（如 ``**X**``）转纯文本。"""
    return text.replace("**", "").replace("`", "").strip()


def _warn_dangerous_tex(markdown: str, warnings: list[str]) -> None:
    for pattern in _DANGEROUS_TEX_PATTERNS:
        if pattern.search(markdown):
            warnings.append(f"检测到 TeX 危险原语 {pattern.pattern}，已转义为纯文本")


def _safe_figure_name(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", name.strip())
    return cleaned if cleaned and not cleaned.startswith(".") else ""


# ===== 溯源附录（可选，#74 联动） =====


def _render_provenance_appendix(report: Mapping[str, Any]) -> str:
    """从 ``review_report`` 直接汇总可审计溯源摘要（不依赖 #74 模块）。"""
    if not report:
        return ""
    stats = report.get("stats") if isinstance(report.get("stats"), Mapping) else {}
    verification = stats.get("reference_verification") if isinstance(stats, Mapping) else None
    claim_stats = (
        report.get("claim_stats") if isinstance(report.get("claim_stats"), Mapping) else {}
    )
    raw_bibliography = report.get("bibliography")
    bibliography: list[Any] = raw_bibliography if isinstance(raw_bibliography, list) else []
    claim_checks = (
        report.get("claim_checks") if isinstance(report.get("claim_checks"), list) else []
    )

    rows: list[tuple[str, str]] = [("参考文献条目", str(len(bibliography)))]
    if isinstance(verification, Mapping):
        labels = {
            "verified": "书目已核验",
            "metadata_mismatch": "元数据不一致",
            "not_found": "来源未找到",
            "unverified": "未能核验",
        }
        for key, label in labels.items():
            value = verification.get(key)
            if isinstance(value, int):
                rows.append((label, str(value)))
    if claim_stats:
        total = claim_stats.get("total")
        supported = claim_stats.get("supported")
        if isinstance(total, int):
            rows.append(("论断核验总数", str(total)))
        if isinstance(supported, int):
            rows.append(("论断完全支持数", str(supported)))
    elif claim_checks:
        rows.append(("论断核验总数", str(len(claim_checks))))

    body_lines = [
        "\\section*{附录：可审计溯源摘要}",
        "本附录由 VeriPaper 根据任务运行记录自动汇总，供导师抽查与投稿补充材料使用。",
        "\\begin{table}[htbp]\\centering\\small",
        "\\begin{tabular}{ll}",
        "\\toprule",
        "指标 & 数值 \\\\",
        "\\midrule",
    ]
    for label, value in rows:
        body_lines.append(f"{_escape_latex(label)} & {_escape_latex(value)} \\\\")
    body_lines.extend(
        (
            "\\bottomrule",
            "\\end{tabular}",
            "\\end{table}",
        )
    )
    return "\n".join(body_lines)
