"""复盘 Agent：日志收集 → 错误归因 → 性能统计。

职责：
1. 日志收集：汇总全链路执行日志（成功/失败/重试）
2. 错误归因：LLM 驱动的根因分析，定位失败原因
3. 性能统计：成功率/重试次数/平均耗时等指标

设计要点：
- 日志通过 Agent 间消息异步采集，不阻塞主流程
- LLM 归因可降级：无 LLM 时返回规则统计，保证可用
- 引用核验（Issue #3 / 计划 §2.6）可选注入：注入 ``reference_verifier`` 时核验参考文献
  并把统计写进 ``stats["reference_verification"]``；**未注入时行为与既有版本完全一致**
"""

from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable, Mapping
from typing import TYPE_CHECKING, Any

from app.core.logging import get_logger
from app.llm.models import Message, MessageRole
from app.orchestration.base_agent import BaseAgent
from app.orchestration.messages import AgentMessage
from app.tools.literature.models import (
    ReferenceCandidate,
    ReferenceVerdict,
    ReferenceVerification,
)

if TYPE_CHECKING:  # 仅类型检查期导入：运行期按需懒加载，避免编排层强依赖知识库服务包
    from app.knowledge.services.reference_verifier import ReferenceVerifier

logger = get_logger(__name__)

#: 判定态 → 中文标签（与 `citation_validator` 的报告口径保持一致）
_VERDICT_LABELS: tuple[tuple[str, str], ...] = (
    ("verified", "已验证"),
    ("metadata_mismatch", "元数据不符"),
    ("not_found", "未找到"),
    ("unverified", "未核验"),
)

#: 中文源跳过态（Issue #67）：只在确有中文源条目时展示，避免旧任务凭空多出「0 条」。
_CN_VERDICT_VALUE = "cn_source_unverified"
_CN_VERDICT_LABEL = "中文源·未核验"
_VERDICT_LABEL_MAP: dict[str, str] = {**dict(_VERDICT_LABELS), _CN_VERDICT_VALUE: _CN_VERDICT_LABEL}

#: 核验统计章节标题：正文已有该章节时（复盘产物 → 导出）不得重复追加
_REFERENCE_SECTION = "## 引用核验"

#: `verification_reason` 截断长度：异常信息可能很长，避免污染 bibliography
_MAX_REASON_LENGTH = 200


def _retraction_label(value: Any) -> str:
    """撤稿三态标签（与四态核验正交）。

    - ``True`` → 已撤稿；
    - ``False`` → 来源明确未标记撤稿，**不等于「安全」**；
    - ``None`` / 缺失 → 撤稿状态未知（来源不可用或无该字段）。

    与导出侧各保留一份实现：标签只有一个，没必要为它制造跨层依赖。
    """
    if value is True:
        return "已撤稿"
    if value is False:
        return "未标记撤稿"
    return "撤稿状态未知"


def _verification_mark(status: Any, is_retracted: Any = None) -> str:
    """参考文献行的核验标记；无核验信息（老数据 / 未注入核验器）时返回空串。"""
    if not isinstance(status, str) or not status:
        return ""
    label = _VERDICT_LABEL_MAP.get(status, status)
    return f"（核验：{label}；{_retraction_label(is_retracted)}）"


def _summary_count(summary: Mapping[str, Any], key: str) -> int:
    """统计值容错：非整数字段按 0 处理，避免脏 stats 让报告组装失败。"""
    value = summary.get(key, 0)
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return value


def _verification_line(summary: Mapping[str, Any]) -> str:
    """`## 引用核验` 章节正文（复盘与导出共用同一展示口径）。"""
    counts = " / ".join(
        f"{label} {_summary_count(summary, verdict)} 条" for verdict, label in _VERDICT_LABELS
    )
    # 中文源跳过态（Issue #67）：有中文源时才追加，避免旧任务显示「中文源·未核验 0 条」。
    cn_count = _summary_count(summary, _CN_VERDICT_VALUE)
    if cn_count > 0:
        counts += f" / {_CN_VERDICT_LABEL} {cn_count} 条"
    switch = "开启" if summary.get("intercepted") else "关闭"
    line = (
        f"引用核验：{counts} / 已拦截 {_summary_count(summary, 'dropped')} 条；拦截开关：{switch}"
    )
    # 来源质量（Issue #31）：只在确有标记时追加，避免把「未评估」写成「零风险」。
    quality_parts = [
        f"{label} {_summary_count(summary, flag)} 条"
        for flag, label in (
            ("retracted", "已撤稿"),
            ("preprint", "预印本"),
            ("low_citation", "低被引"),
        )
        if _summary_count(summary, flag) > 0
    ]
    if quality_parts:
        line += f"；来源质量：{' / '.join(quality_parts)}"
    return line


def _renumber_citations(
    content: str,
    node_id: str,
    local_to_global: dict[tuple[str, int], int],
) -> str:
    """把节点正文的局部 [E#] 重写成全局编号（Issue #17）。

    ## 为什么必须重写

    每个节点的证据池各自从 [E1] 编号，正文拼接后 [E18] 可能与参考文献
    第 18 条毫无关系——结果页「引用可追溯性 100」与「暂无/对不上参考文献」
    同屏出现，就是这里的编号语义断裂。

    ## 映射怎么建

    executor 现在随 ExecutionResult 返回 `cited_indices`（正文引用的
    节点证据池原编号，与 `evidence` 一一对应）。第一次遇到某个 URL 时
    分配全局编号；同一节点再次引用同一 URL 保持一致。

    历史负载没有 `cited_indices`：退化按 evidence 列表顺序当局部编号。
    正文引用了映射里不存在的编号（跨节点幻觉，正常流程会被校验拦下）
    时保留原编号——诚实优于静默篡改。
    """
    mapping = {n: g for (nid, n), g in local_to_global.items() if nid == node_id}
    if not mapping:
        return content

    def _replace(match: re.Match[str]) -> str:
        number = int(match.group(1))
        return f"[E{mapping.get(number, number)}]"

    # 只替换「独立」的引用标记：`[[E1]]`（wikilink）与 `[E2](url)`（markdown 链接）
    # 里的方括号不是引用语义，重写会静默改掉链接文本 → 保留原样。
    return re.sub(r"(?<!\[)\[E(\d+)\](?!\]|\()", _replace, content)


def _contributes_to_body(result: Any, *, has_write_nodes: bool = False) -> bool:
    """该节点内容是否应进入复盘正文（Issue #7 + P0-4）。

    - 有正式撰稿节点（`write`）时：**只保留 `write` 节点**成稿正文，严禁将上游
      `extract` 节点的证据提取草稿与 `write` 同时混拼，避免大面积正文重复与
      局部引用编号错位（P0-4）；
    - 无 `write` 节点（仅含 `extract` 的小图或未标 `node_type` 的历史负载）时：
      向后兼容保留 `extract` 节点；
    - `search` / `validate` / `review` 与 `content_role="aggregated"` 一律不进正文。
    """
    role = str(getattr(result, "content_role", "") or "")
    if role == "aggregated":
        return False
    node_type = str(getattr(result, "node_type", "") or "")
    if role == "authored":
        return not (has_write_nodes and node_type == "extract")
    if not node_type:
        return True
    if has_write_nodes:
        return node_type == "write"
    return node_type in {"extract", "write"}


_INLINE_MODEL_INFER_PREFIX = re.compile(r"(?:模型推断[：:]\s*|（模型推断）|\(模型推断\))")
_EXTRACT_HEADING_RE = re.compile(r"^#{1,3}\s+.*证据局限性说明\s*$")
_CITE_TAG_RE = re.compile(r"\s*\[E\d+\]")
#: 带编号的引用标记（连同前面的空白一起匹配，剔除后不会留下双空格）。
_CITE_MARKER_RE = re.compile(r"\s*\[E(\d+)\]")


def _strip_unknown_citations(text: str, allowed: set[int]) -> str:
    """剔除不在参考文献编号集合里的引用标记（Issue #25 复盘舷窗回归）。

    ## 为什么需要这层兜底

    LLM 润色看到的节点内容已经按 ``local_to_global`` 全局化（见
    ``_build_literature_review``），但仍可能凭训练习惯补写「[E12]」之类的编号，
    或复述未被引用的局部编号。落库前闸门只认成稿里的 ``[E#]`` 与最终
    bibliography 的双向一致，任何多余编号都会让整篇报告被判失败。

    因此这里以最终 bibliography 为唯一真源：合法编号原样保留，悬空编号连同
    前面的空白一起删除，保证不会留下 ``差异 [E3]。`` 这样的死标记。
    """

    def _replace(match: re.Match[str]) -> str:
        return match.group(0) if int(match.group(1)) in allowed else ""

    return _CITE_MARKER_RE.sub(_replace, text)


def _strip_internal_noise(text: str) -> str:
    """剥离节点生成内容中的内部推理提示词标记（如「模型推断：」）。"""
    return _INLINE_MODEL_INFER_PREFIX.sub("", text).strip()


def _assemble_body(body_parts: list[str]) -> str:
    """拼接正文并去除重复段落（含忽略 [E#] 差异的跨节点重复段，P0-4）。

    同时剔除受管章节（`## 参考文献` / `## 局限性` / `## 引用核验`）及仅属于
    内部过程的证据小节标题（如 `### 证据局限性说明`）。
    """
    paragraphs: list[str] = []
    seen: set[str] = set()
    skipping = False
    for part in body_parts:
        filtered_lines: list[str] = []
        for raw_line in part.splitlines():
            line = _strip_internal_noise(raw_line)
            line_stripped = line.strip()
            heading = _managed_section_heading(line_stripped)
            if heading is not None or _EXTRACT_HEADING_RE.match(line_stripped):
                skipping = True
                continue
            if line_stripped.startswith("#"):
                skipping = False
            if skipping:
                continue
            filtered_lines.append(line)
        for block in "\n".join(filtered_lines).split("\n\n"):
            stripped = block.strip()
            if not stripped:
                continue
            # 忽略 [E#] 编号后对比指纹：避免同一论据仅因局部编号不同（[E7] vs [E14]）躲过去重
            dedup_target = _CITE_TAG_RE.sub("", stripped)
            key = re.sub(r"\s+", " ", dedup_target).strip()
            if not key or key in seen:
                continue
            seen.add(key)
            paragraphs.append(stripped)
    return "\n\n".join(paragraphs)


#: 由复盘统一生成、节点正文不得自带的章节标题
_MANAGED_SECTIONS = ("参考文献", "局限性", "引用核验")


def _managed_section_heading(block: str) -> str | None:
    """若该块是受管章节标题（`## 参考文献` 等），返回章节名；否则 None。"""
    match = re.match(r"^#{1,3}\s+(.+?)\s*$", block)
    if match is None:
        return None
    title = match.group(1).strip()
    for name in _MANAGED_SECTIONS:
        if title == name or title.startswith(f"{name}：") or title.startswith(f"{name}:"):
            return name
    return None


def _enrich_reference_entry(entry: dict[str, Any], artifact: Mapping[str, Any]) -> None:
    """把检索结果元数据补进参考文献条目（Issue #4 / 计划 §1.5）。

    设计约束：
    - **只在缺键时补**，不覆盖 reviewer 已有取值；
    - 条目若来自证据片段（没有作者）而同 URL 有真实检索记录，则用**真实题名**替换摘录标题
      （否则 CSL 渲染出的参考文献会把 60 字摘录当题名）；
    - `language` 必须落库：缺失会让逐条 locale 退化（英文条目被渲染成「等」）。
    仅依赖 `app.tools.csl.models` 的纯函数，不触发任何网络。
    """
    from app.tools.csl.models import (
        clean_csl_title,
        detect_language,
        parse_year,
        strip_html_tags,
    )

    title = clean_csl_title(artifact.get("title"))
    authors = [
        strip_html_tags(item) for item in (artifact.get("authors") or []) if strip_html_tags(item)
    ]

    if title and not entry.get("authors") and clean_csl_title(entry.get("title")) != title:
        entry["title"] = title
    if authors and not entry.get("authors"):
        entry["authors"] = authors
    if entry.get("year") is None:
        year = parse_year(artifact.get("published_at") or artifact.get("issued"))
        if year is not None:
            entry["year"] = year
    if not entry.get("language"):
        entry["language"] = detect_language(
            title=str(entry.get("title") or title),
            authors=[str(item) for item in (entry.get("authors") or authors)],
        )
    for key in ("doi", "DOI"):
        value = artifact.get(key)
        if value and not entry.get("doi"):
            entry["doi"] = str(value)
            break
    if artifact.get("type") and not entry.get("type"):
        entry["type"] = str(artifact["type"])


def _normalize_corpus_metadata(raw: Any) -> dict[str, dict[str, Any]]:
    """把任务语料清单归一化成 ``doc_id → 权威题录``。

    锁定语料任务的写节点证据只有 ``doc_id`` 与「题名-作者连写」的 ``doc_title``，
    ``source_url`` 为空 → 匹配不到检索 artifacts，作者/年份必然丢失。任务语料
    （``config.corpus_items``）是用户确认过的权威来源，按 doc_id 回填即可，零外呼。

    缺 ``doc_id``（无法与证据对上）或题名的条目直接跳过，不编造。
    """
    if not isinstance(raw, (list, tuple)):
        return {}

    # 方法内导入：与 `_enrich_reference_entry` 同策略，编排层不强依赖工具包加载期
    from app.tools.csl.models import clean_csl_title, parse_year
    from app.tools.literature.locked_corpus_source import infer_year_from_identifiers

    by_doc: dict[str, dict[str, Any]] = {}
    for item in raw:
        if not isinstance(item, Mapping):
            continue
        doc_id = str(item.get("doc_id") or "").strip()
        title = clean_csl_title(item.get("title") or item.get("doc_title"))
        if not doc_id or not title:
            continue
        authors = [text for value in (item.get("authors") or []) if (text := str(value).strip())]
        doi = str(item.get("doi") or "").strip()
        url = str(item.get("url") or "").strip()
        entry: dict[str, Any] = {"title": title, "authors": authors}
        # 语料 year 允许为空：与检索记录一致，能从 DOI/URL 确定年份时兜底（不编造）
        year = parse_year(item.get("year")) or infer_year_from_identifiers(doi, url)
        if year is not None:
            entry["year"] = year
        journal = str(item.get("journal") or "").strip()
        if journal:
            entry["journal"] = journal
        if doi:
            entry["doi"] = doi
        by_doc[doc_id] = entry
    return by_doc


def _apply_corpus_metadata(
    bibliography: list[dict[str, Any]],
    corpus_metadata: Mapping[str, Mapping[str, Any]],
) -> int:
    """按 doc_id 用任务语料的权威题录校正参考文献条目，返回改写条数。

    语料是用户确认过的来源，因此这里允许**覆盖**评审链路上已写入的题名：
    写节点的 ``doc_title`` 形如「题名-作者连写」（语料导入时用于去重的后缀），
    直接渲染会得到「……设计与开发-王世豪」这种文件名式题名，既不是题名也不是
    作者字段。作者/年份同时按 doc_id 回填，修复「参考文献只有链接没有责任者」。
    """
    if not corpus_metadata:
        return 0

    from app.tools.csl.models import detect_language

    applied = 0
    for entry in bibliography:
        doc_id = str(entry.get("doc_id") or "").strip()
        meta = corpus_metadata.get(doc_id) if doc_id else None
        if not isinstance(meta, Mapping):
            continue
        title = str(meta.get("title") or "").strip()
        if title:
            entry["title"] = title
        authors = [str(item) for item in (meta.get("authors") or []) if str(item).strip()]
        if authors:
            entry["authors"] = authors
        year = meta.get("year")
        if isinstance(year, int) and not isinstance(year, bool):
            entry["year"] = year
        journal = str(meta.get("journal") or "").strip()
        if journal:
            entry["journal"] = journal
        doi = str(meta.get("doi") or "").strip()
        if doi:
            entry["doi"] = doi
        # language 决定逐条 locale 切换（中文条目被渲染成英文样式会输出「等」）
        if not entry.get("language"):
            entry["language"] = detect_language(
                title=str(entry.get("title") or title),
                authors=[str(item) for item in (entry.get("authors") or authors)],
            )
        applied += 1
    return applied


def _strip_bibliography_author_suffixes(bibliography: list[dict[str, Any]]) -> int:
    """剥离参考文献题名尾部的「-作者连写」后缀（issue 体检 P0-2），返回改写条数。

    锁定语料路径在 ``_apply_corpus_metadata`` 后通常已拿到权威题名；自动检索 /
    元数据路径仍可能带「题名-王茁轩申越」式后缀——有了作者后按作者精确比对兜底，
    没有作者的条目退化为「短横线 + 4~40 个汉字」的保守启发式。
    """
    from app.tools.csl.models import strip_title_author_suffix

    changed = 0
    for entry in bibliography:
        title = str(entry.get("title") or "")
        authors = [str(item) for item in (entry.get("authors") or []) if str(item).strip()]
        cleaned = strip_title_author_suffix(title, authors)
        if cleaned != title:
            entry["title"] = cleaned
            changed += 1
    return changed


#: 摘要句末标点（盲审 Fix 2）：缺失时截到最后一个完整句，绝不输出半句。
_SENTENCE_END_CHARS = "。！？.!?"


def _bibliography_dedupe_key(entry: Mapping[str, Any]) -> str:
    """盲审 Fix 1：同一篇文献的「归一化题名 + 第一作者（或 DOI）」去重键。"""
    from app.tools.csl.models import strip_html_tags

    title = re.sub(
        r"[^0-9a-z\u4e00-\u9fff]+",
        "",
        strip_html_tags(str(entry.get("title") or "")).casefold(),
    )
    doi = re.sub(r"[^0-9a-z./-]+", "", str(entry.get("doi") or "").strip().casefold())
    if not title:
        return f"doi:{doi}" if doi else f"row:{entry.get('index')}"
    if doi:
        return f"{title}|{doi}"
    authors = entry.get("authors")
    first = ""
    if isinstance(authors, str):
        first = authors.split(";")[0]
    elif isinstance(authors, (list, tuple)) and authors:
        first = str(authors[0])
    elif isinstance(authors, Mapping):
        first = str(authors.get("literal") or authors.get("family") or "")
    first = re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", first.casefold())
    return f"{title}|{first}" if first else title


def _dedupe_bibliography(
    entries: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[int, int]]:
    """按题名+第一作者/DOI 合并重复条目，返回（去重后条目, 旧 index → 新 index）。

    生产 v2 事故：同一篇文献从 `doc:` 与 URL 两条路径各登记一次 → 文末出现
    缺 [4]、两条 [5]，正文与之错位。保留首条并用后续条目非空字段补齐；
    题名取更完整的一条；重建 1..N 连续 index。
    """
    merged: list[dict[str, Any]] = []
    positions: dict[str, int] = {}
    remap: dict[int, int] = {}
    for entry in entries:
        old_index = entry.get("index")
        key = _bibliography_dedupe_key(entry)
        position = positions.get(key)
        if position is None:
            positions[key] = len(merged) + 1
            merged.append(dict(entry))
            new_index = len(merged)
        else:
            new_index = position
            target = merged[position - 1]
            for field, value in entry.items():
                if field == "index":
                    continue
                current = target.get(field)
                if field == "title" and isinstance(value, str):
                    if len(value.strip()) > len(str(current or "").strip()):
                        target[field] = value
                elif current in (None, "", [], ()):
                    target[field] = value
        if isinstance(old_index, int):
            remap[old_index] = new_index
    for position, entry in enumerate(merged, start=1):
        entry["index"] = position
    return merged, remap


def _prune_orphan_bibliography(
    assembled_body: str, entries: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], dict[int, int]]:
    """删除「正文从未引用」的孤儿参考文献并重建连续编号。

    任务级 `citation_consistency_audit` 要求「正文引用 ↔ 参考文献」双向一致；
    `search` 侧登记但最终正文未使用的条目（或只在被 `_assemble_body` 去重掉的
    重复段落里出现的引用）会成为孤儿，导致整个任务被判引用校验失败
    （2026-12-02 冒烟实测 orphan_entries=[6]）。返回（裁剪后条目, 旧 index → 新 index）。
    """
    cited = {int(number) for number in re.findall(r"\[E(\d+)\]", assembled_body or "")}
    kept: list[dict[str, Any]] = []
    remap: dict[int, int] = {}
    for entry in entries:
        raw_index = entry.get("index")
        old_index = int(raw_index) if isinstance(raw_index, int) else 0
        if old_index and old_index not in cited:
            continue
        if old_index:
            remap[old_index] = len(kept) + 1
        kept.append({**entry, "index": len(kept) + 1})
    return kept, remap


def _remap_citation_numbers(text: str, remap: Mapping[int, int]) -> str:
    """正文 [E#] 同步去重后的全局编号；缺映射保留原编号（诚实优于篡改）。"""
    if not remap:
        return text

    def _replace(match: re.Match[str]) -> str:
        number = int(match.group(1))
        return f"[E{remap.get(number, number)}]"

    return re.sub(r"\[E(\d+)\]", _replace, text)


_ABSTRACT_MAX_CHARS = 350
_ABSTRACT_MIN_TRIM = 180


def _finalize_abstract(text: str) -> str:
    """盲审 Fix 2：摘要必须是完整句；无机器摘要/半句时返回空串（由导出侧省略）。

    旧实现：LLM polish 缺失 abstract 键或整体失败时，用正文首段前 300 字冒充摘要，
    成稿出现「……以何种结」半句。这里只保留「最后完整句」，不足 40 字整段丢弃；
    并对超过 350 字的摘要按句末标点收口，保证成稿摘要落在 200–350 字规格内。
    """
    stripped = text.strip()
    if not stripped:
        return ""
    if stripped[-1] not in _SENTENCE_END_CHARS:
        last = max(stripped.rfind(char) for char in _SENTENCE_END_CHARS)
        if last < 0:
            return ""
        stripped = stripped[: last + 1].strip()
    if len(stripped) > _ABSTRACT_MAX_CHARS:
        window = stripped[:_ABSTRACT_MAX_CHARS]
        boundary = max(window.rfind(char) for char in _SENTENCE_END_CHARS)
        if boundary + 1 >= _ABSTRACT_MIN_TRIM:
            stripped = window[: boundary + 1].strip()
    return stripped


def _non_empty_limitations(items: Any) -> list[str]:
    """过滤「（无）」之类的空占位局限性（口径与导出侧同一实现，避免成稿/导出不一致）。"""
    from app.tools.literature.exporter import _is_empty_limitation_item

    return [str(item) for item in (items or []) if not _is_empty_limitation_item(item)]


_ATTRIBUTION_PROMPT = """请分析以下任务执行日志，定位失败根因并给出改进建议。

执行日志（JSON）：
{logs}

请以 JSON 格式返回（仅输出 JSON）：
{{
  "root_cause": "根因分析（一句话）",
  "failure_pattern": "失败模式分类（如 超时/依赖缺失/逻辑错误）",
  "improvement": "改进建议",
  "confidence": 0.0-1.0
}}
"""


class ReviewerAgent(BaseAgent):
    """复盘 Agent：收集执行日志，归因错误，生成性能统计报告。"""

    def __init__(
        self,
        *,
        reference_verifier: ReferenceVerifier | None = None,
        **kwargs: Any,
    ) -> None:
        """构造复盘 Agent。

        ``reference_verifier`` 为可选注入：为 ``None``（默认）时复盘行为与既有版本逐字一致，
        既不核验也不产生 ``stats["reference_verification"]``。
        """
        super().__init__(**kwargs)
        self.reference_verifier = reference_verifier
        # 执行日志缓冲：按 trace_id 聚合，避免跨任务混淆
        self._logs: dict[str, list[dict[str, Any]]] = {}

    @property
    def agent_type(self) -> str:
        return "reviewer"

    async def _handle_message(self, message: AgentMessage) -> dict[str, Any] | None:
        """接收并缓存执行日志/错误消息。

        复盘 Agent 被动采集，消息驱动而非主动拉取（解耦）。
        """
        trace_id = message.metadata.get("trace_id", "default")
        entry = {
            "from_agent": message.from_agent,
            "message_type": message.message_type.value,
            "content": message.content,
            "timestamp": message.timestamp.isoformat(),
        }
        self._logs.setdefault(trace_id, []).append(entry)
        return None

    async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        """执行复盘：文献场景基于持久化结果组装；否则走日志统计 → 归因。

        input_data 需包含 trace_id（指定要复盘的任务链路）。
        """
        if isinstance(input_data.get("results"), list):
            return await self._build_literature_review(input_data)

        trace_id = input_data.get("trace_id", "default")

        # 步骤1：收集该链路日志
        logs = self._logs.get(trace_id, [])
        if not logs:
            # 兼容直接传入 logs 的场景（如测试）
            logs = input_data.get("logs", [])

        # 步骤2：性能统计
        stats = self._compute_stats(logs)

        # 步骤3：错误归因（仅在有失败时执行）
        root_cause: dict[str, Any] = {}
        if stats["error_count"] > 0:
            root_cause = await self._attribute_errors(logs)

        report = {
            "trace_id": trace_id,
            "summary": self._build_summary(stats, root_cause),
            "stats": stats,
            "root_cause": root_cause,
            "log_count": len(logs),
        }
        logger.info(
            "reviewer_done",
            trace_id=trace_id,
            total_logs=len(logs),
            error_count=stats["error_count"],
        )
        return report

    @staticmethod
    def _normalize_validations(payloads: list[Any]) -> list[Any]:
        """把已持久化的校验结果规范为 `ValidationReport`。

        通用（非文献）校验器会额外返回 rule_check / semantic_check / issues 等键，
        这里只取 ValidationReport 字段；无法解析的条目直接跳过，避免复盘整体失败。
        """
        from app.orchestration.contracts import ValidationReport

        known_fields = set(ValidationReport.model_fields)
        normalized: list[Any] = []
        for item in payloads:
            if isinstance(item, ValidationReport):
                normalized.append(item)
                continue
            if not isinstance(item, dict):
                continue
            try:
                normalized.append(
                    ValidationReport.model_validate(
                        {key: value for key, value in item.items() if key in known_fields}
                    )
                )
            except Exception:
                logger.warning("reviewer_validation_skipped")
        return normalized

    async def _build_literature_review(self, input_data: dict[str, Any]) -> dict[str, Any]:
        """文献场景复盘：只消费已持久化的 ExecutionResult / ValidationReport / 事件统计。

        不调用 arXiv、RAG 或文件工具；LLM 仅用于润色摘要与局限性（无 LLM 时纯规则组装，
        结果保持不变）。
        """
        results_payload = input_data.get("results") or []
        if not results_payload:
            raise ValueError("复盘缺少节点结果")
        from app.orchestration.contracts import ExecutionResult

        results = [ExecutionResult.model_validate(item) for item in results_payload]
        validations = self._normalize_validations(input_data.get("validations") or [])
        topic = str(input_data.get("topic") or "文献综述")
        # 参考文献渲染样式（Issue #72 用户体验反馈）：任务创建时选择的引用样式，
        # 未指定则用 CSL 默认样式（GB/T 7714-2025 顺序编码制）。
        citation_style = str(input_data.get("citation_style") or "").strip() or None
        event_stats = dict(input_data.get("event_stats") or {})
        # 锁定语料任务的权威题录：写节点证据只有 doc_id（source_url 为空），
        # 靠它回填作者/年份并覆盖「题名-作者连写」的文件名式题名（用户反馈 2026-12-01）。
        corpus_metadata = _normalize_corpus_metadata(input_data.get("corpus_metadata"))

        # 证据形状留痕（Issue #17）：search 节点 ev=0（走 artifacts）、
        # write 节点的 chunk 证据 URL 可能为空——这是排查「编号脱节」的关键观测点
        logger.info(
            "reviewer_results_shape",
            shapes=[
                {
                    "node_id": r.node_id,
                    "ev": len(r.evidence),
                    "ci": len(r.cited_indices or []),
                    "urls": [
                        str(getattr(i, "source_url", None) or "")[:40] for i in r.evidence[:3]
                    ],
                }
                for r in results
            ],
        )

        body_parts: list[str] = []
        citations: dict[str, dict[str, Any]] = {}
        #: (node_id, 局部编号) → 全局编号（Issue #17）。
        #: 各节点的 [E#] 是**节点局部编号**，正文拼接后 [E18] 在 bibliography 里
        #: 可能不存在——必须把正文引用重写成全局编号，才能与参考文献一一对应。
        local_to_global: dict[tuple[str, int], int] = {}
        url_to_global: dict[str, int] = {}

        def _register_evidence(url: str, entry: dict[str, Any]) -> None:
            # 首次登记即分配全局编号（dict 插入序 = 全局序）；重复 URL 保持一致
            if url and url not in citations:
                citations[url] = entry
                url_to_global[url] = len(citations)

        has_write_nodes = any(getattr(r, "node_type", None) == "write" for r in results)

        # 优先按「进入正文」的作者节点排序，保证正文中 [E#] 与参考文献前序一致
        ordered_results = [
            *(r for r in results if _contributes_to_body(r, has_write_nodes=has_write_nodes)),
            *(r for r in results if not _contributes_to_body(r, has_write_nodes=has_write_nodes)),
        ]

        from app.tools.csl.models import clean_csl_title

        for result in ordered_results:
            content = (result.content or "").strip()
            node_id = str(result.node_id)
            in_body = bool(
                content and _contributes_to_body(result, has_write_nodes=has_write_nodes)
            )

            # ① 先登记本节点证据 → 建立局部编号 → 全局编号映射
            # 有 write 节点时，非作者节点（如 extract）只作已有条目补充，不再凭空新增未引参考文献
            allow_new_from_evidence = in_body or not has_write_nodes
            evidence_items = list(result.evidence)
            cited_numbers = [int(n) for n in (result.cited_indices or [])]
            pairs = (
                list(zip(cited_numbers, evidence_items, strict=False))
                if cited_numbers
                else list(enumerate(evidence_items, start=1))
            )
            for local_no, item in pairs:
                url = str(item.source_url) if getattr(item, "source_url", None) else ""
                # P0-5：知识库 PDF 的多个 chunk 共享同一 doc_id，必须按 doc_id 聚合成 1 条文献！
                key = url or (f"doc:{item.doc_id}" if item.doc_id else f"text:{item.excerpt[:40]}")
                if key and key not in citations and allow_new_from_evidence:
                    doc_title = clean_csl_title(getattr(item, "doc_title", None))
                    citations[key] = {
                        "title": doc_title or item.excerpt[:60],
                        "source_url": url or None,
                        "doc_id": str(item.doc_id) if item.doc_id else None,
                        "chunk_id": str(item.chunk_id) if item.chunk_id else None,
                    }
                    url_to_global[key] = len(citations)
                elif key and key in citations:
                    # 已有条目补充更完整的文档真实标题（覆盖早期截断分块片段）
                    doc_title = clean_csl_title(getattr(item, "doc_title", None))
                    if doc_title and citations[key].get("title") != doc_title:
                        citations[key]["title"] = doc_title
                if key and key in url_to_global:
                    local_to_global[(node_id, local_no)] = url_to_global[key]
            # search 节点的 artifacts 带完整文献元数据（title/authors/DOI）
            for artifact in result.artifacts:
                url = str(artifact.get("source_url") or "")
                if (
                    url
                    and url not in citations
                    and (
                        not has_write_nodes
                        or not any(
                            _contributes_to_body(r, has_write_nodes=has_write_nodes) and r.evidence
                            for r in results
                        )
                    )
                ):
                    _register_evidence(
                        url,
                        {
                            "title": clean_csl_title(
                                artifact.get("title") or artifact.get("source_id")
                            ),
                            "source_url": url,
                            "source_id": artifact.get("source_id"),
                        },
                    )
                if url and url in citations:
                    # Issue #4：补齐 CSL 渲染所需的元数据（作者/年份/语言/DOI/类型）
                    _enrich_reference_entry(citations[url], artifact)

            # ② 再重写正文：局部 [E#] → 全局 [E#]（映射缺号保留原编号，诚实优于篡改）
            if in_body:
                body_parts.append(_renumber_citations(content, node_id, local_to_global))

        bibliography = [
            {"index": index, **entry} for index, entry in enumerate(citations.values(), start=1)
        ]
        enriched = _apply_corpus_metadata(bibliography, corpus_metadata)
        if enriched:
            logger.info("reviewer_corpus_metadata_applied", entries=enriched)
        # issue 体检 P0-2：自动检索/元数据路径仍可能带「题名-作者连写」后缀
        stripped = _strip_bibliography_author_suffixes(bibliography)
        if stripped:
            logger.info("reviewer_bibliography_title_suffix_stripped", entries=stripped)
        # 盲审 Fix 1：同一篇文献可能从 doc:/url 两条路径各登记一次 → 去重并重建连续编号;
        # 正文与 claim_checks 的 [E#] 一并重映射，否则正文标记与文末条目错位。
        bibliography, bibliography_remap = _dedupe_bibliography(bibliography)
        if len(bibliography) != len(citations):
            logger.info(
                "reviewer_bibliography_deduplicated",
                before=len(citations),
                after=len(bibliography),
            )
            body_parts = [_remap_citation_numbers(part, bibliography_remap) for part in body_parts]
        # 冒烟实测（#48）：正文按「忽略 [E#] 差异的指纹」跨节点去重后，某些引用只
        # 出现在被丢弃的重复段落里；search 侧登记但正文未使用的条目也会留下孤儿。
        # 任务级 `citation_consistency_audit` 对「正文引用 ↔ 参考文献」做双向校验，
        # 孤儿条目会让整个任务判 FAILED（reason「参考文献中的 [E6] 未被正文引用」）。
        # 这里按**最终正文**实际出现过的 [E#] 裁剪 bibliography，并把正文与
        # claim_checks 的编号按「去重映射 → 裁剪映射」组合重映射，保证双向一致。
        # 仅在存在 write 节点（新编排）时启用：旧单节点/纯 artifacts 形态（单元测试
        # 与历史任务）没有「正文引用集」概念，保持既有 bibliography 形状不变。
        assembled_body = _assemble_body(body_parts)
        bibliography_before_prune = len(bibliography)
        if has_write_nodes:
            bibliography, prune_remap = _prune_orphan_bibliography(assembled_body, bibliography)
        else:
            prune_remap = {}
        if len(bibliography) != bibliography_before_prune:
            logger.info(
                "reviewer_bibliography_orphans_pruned",
                before=bibliography_before_prune,
                after=len(bibliography),
            )
            body_parts = [_remap_citation_numbers(part, prune_remap) for part in body_parts]
            bibliography_remap = {
                old: prune_remap[deduped]
                for old, deduped in bibliography_remap.items()
                if deduped in prune_remap
            }
        # Issue #3：核验最终 bibliography（导出报告展示的就是这份列表）
        bibliography, verification_summary = await self._verify_bibliography(bibliography)
        allowed_citations = {
            int(entry["index"])
            for entry in bibliography
            if isinstance(entry.get("index"), int) and entry["index"] > 0
        }
        scores = self._literature_scores(validations)
        issues = [
            check.message
            for validation in validations
            for check in validation.checks
            if not check.passed
        ] + [validation.feedback for validation in validations if validation.feedback]

        # 盲审 Fix 2：不再用正文首段前 300 字冒充摘要；LLM polish 缺失 abstract
        # 时保持为空（导出侧省略摘要章节），避免成稿出现半句。
        abstract = ""
        limitations: list[str] = [
            validation.feedback for validation in validations if validation.feedback
        ]

        # Issue #31 Phase 2：论断核验的引用编号是**节点局部**编号，
        # 必须按 local_to_global 重写成与最终正文一致的全局 [E#]，
        # 否则前端点 [E3] 会打开另一篇文献的证据（引用错配比没有更糟）。
        claim_checks = self._globalize_claims(validations, local_to_global, bibliography_remap)
        from app.orchestration.validation.claim_verification import summarize_claim_checks

        claim_stats = summarize_claim_checks(claim_checks)

        if self.llm is not None:
            # Issue #25：润色输入也必须先全局编号。原始节点 content 里是各节点
            # 自己的局部 [E#]（每个节点从 E1 起），直接喂给 LLM 会让它在摘要/
            # 局限性里复述局部编号，与最终 bibliography 错位 → 落库前闸门判失败
            # （生产任务 b79d0e43 两次失败即此因）。
            polish_results: list[Any] = []
            for result in results:
                payload = result.model_dump(mode="json")
                payload["content"] = _renumber_citations(
                    str(payload.get("content") or ""),
                    str(payload.get("node_id") or ""),
                    local_to_global,
                )
                polish_results.append(payload)

            polished = await self._polish_literature_review(
                topic, polish_results, validations, event_stats
            )
            abstract = str(polished.get("abstract") or "")
            refined = polished.get("limitations")
            if isinstance(refined, list) and refined:
                limitations = [str(item) for item in refined]

        # Issue #25：摘要/局限性的引用编号以最终 bibliography 为准兜底过滤，
        # 合法编号保留、悬空编号剔除（确定性 limitations 也一并过滤）。
        abstract = _finalize_abstract(_strip_unknown_citations(abstract, allowed_citations))
        limitations = [_strip_unknown_citations(item, allowed_citations) for item in limitations]
        # 用户反馈 2026-12-01：局限性全是「（无）」空占位时不该在成稿里输出整节
        limitations = _non_empty_limitations(limitations)

        final_markdown = self._compose_review_markdown(
            topic=topic,
            abstract=abstract,
            body=_assemble_body(body_parts),
            limitations=limitations,
            bibliography=bibliography,
            reference_verification=verification_summary,
            citation_style=citation_style,
        )
        stats = {
            "node_count": len(results),
            "event_count": int(event_stats.get("event_count", 0)),
            "total_tokens": sum(
                result.prompt_tokens + result.completion_tokens for result in results
            ),
            "documents": len(bibliography),
            "validations": len(validations),
            "title": topic,
            "abstract": abstract,
            "limitations": limitations,
        }
        if verification_summary is not None:
            stats["reference_verification"] = verification_summary
        # Issue #85：把 extract 节点正文里的「机制 / 边界 / 开放瓶颈」三元组
        # 解析进 stats（纯正则、失败即跳过），供选题构思卡片聚合使用。
        try:
            from app.tools.literature.idea_card_builder import parse_extract_insights

            extract_insights = parse_extract_insights(results, local_to_global, bibliography_remap)
            if extract_insights:
                stats["extract_insights"] = extract_insights
        except Exception as exc:  # pragma: no cover - 解析失败绝不阻断复盘
            logger.warning("reviewer_extract_insights_failed", error=str(exc))

        # Issue #32 Phase 3：聚合研究空白矩阵（失败时降级为 None，绝不阻断主报告交付）
        evidence_matrix_payload: dict[str, Any] | None = None
        raw_questions = input_data.get("research_questions")
        if isinstance(raw_questions, list) and raw_questions:
            try:
                from app.orchestration.services.evidence_matrix import build_evidence_matrix

                raw_titles = input_data.get("node_titles")
                node_titles = (
                    {str(k): str(v) for k, v in raw_titles.items()}
                    if isinstance(raw_titles, Mapping)
                    else None
                )
                matrix = build_evidence_matrix(
                    [str(q) for q in raw_questions],
                    claim_checks,
                    bibliography,
                    node_titles=node_titles,
                    topic=topic,
                )
                evidence_matrix_payload = matrix.model_dump()
            except Exception as exc:
                logger.warning("reviewer_evidence_matrix_failed", error=str(exc))
                evidence_matrix_payload = None

        logger.info(
            "reviewer_literature_done",
            topic=topic,
            nodes=len(results),
            citations=len(citations),
        )
        return {
            "summary": f"共 {len(results)} 个节点完成，引用 {len(citations)} 条文献。",
            "final_markdown": final_markdown,
            "bibliography": bibliography,
            "scores": scores,
            "issues": issues,
            "stats": stats,
            "claim_checks": [item.model_dump() for item in claim_checks],
            "claim_stats": claim_stats,
            "evidence_matrix": evidence_matrix_payload,
        }

    @staticmethod
    def _globalize_claims(
        validations: list[Any],
        local_to_global: dict[tuple[str, int], int],
        bibliography_remap: Mapping[int, int] | None = None,
    ) -> list[Any]:
        """把各节点的论断核验结论重写成最终正文的全局引用编号。

        映射缺失时**保留原编号**并把 `cited_ref_ids` 置空：宁可少一条对应，
        也不能把局部编号直接当全局编号喂给前端（会打开错误的文献）。
        盲审 Fix 1：bibliography 去重后编号会整体前移，这里再走一次
        `bibliography_remap`，否则 claim_checks 仍指向旧编号（错误文献）。
        """
        globalized: list[Any] = []
        for validation in validations:
            for check in getattr(validation, "claim_checks", []) or []:
                node_id, sep, _ = check.claim_id.partition(":")
                refs: list[str] = []
                for ref in check.cited_ref_ids:
                    number = int(ref[1:]) if ref.startswith("E") and ref[1:].isdigit() else None
                    if not sep or number is None:
                        continue
                    mapped = local_to_global.get((node_id, number))
                    if mapped is not None:
                        final = (bibliography_remap or {}).get(mapped, mapped)
                        refs.append(f"E{final}")
                if refs or not check.cited_ref_ids:
                    globalized.append(check.model_copy(update={"cited_ref_ids": refs}))
        return globalized

    async def _verify_bibliography(
        self, bibliography: list[dict[str, Any]]
    ) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
        """核验最终 bibliography，返回（拦截后的条目, ``stats`` 汇总）。

        语义（计划 §2.6）：
        - 候选由 ``candidates_from_bibliography`` 从**最终 bibliography** 构造
          （导出报告展示的就是这份列表）；
        - 核验器抛异常时降级为「全部未核验」：既不因此让复盘失败，也不据此剔除任何条目；
        - ``intercept_unverified`` 打开时只剔除 ``blocked_keys``（元数据不符 / 未找到），
          ``unverified`` 一律保留（外部源故障不得惩罚/误伤）；
        - 拦截后重新连续编号（index 从 1 开始），剔除条数记入 ``dropped``；
        - 未注入核验器时原样返回，且不产生任何新 stats 键（旧行为完全不变）。
        """
        verifier = self.reference_verifier
        if verifier is None:
            return bibliography, None

        # 方法内导入：编排层不静态依赖知识库服务包，测试注入 fake 即可，无需真实客户端
        from app.knowledge.services.reference_verifier import (
            blocked_keys,
            candidates_from_bibliography,
            summarize_verifications,
        )

        candidates: list[ReferenceCandidate] = []
        keys: list[str | None] = []
        for entry in bibliography:
            # 逐条构造：既复用冻结的候选口径，又能把结论精确映射回对应条目
            built = candidates_from_bibliography([entry])
            candidate = built[0] if built else None
            keys.append(candidate.key if candidate is not None else None)
            if candidate is not None:
                candidates.append(candidate)

        try:
            verifications = await verifier.verify_many(candidates)
        except Exception as exc:
            # 核验失败绝不能让复盘整体失败：降级为「全部未核验」，且一条都不拦截
            logger.warning("reviewer_reference_verification_failed", error=str(exc))
            verifications = [
                self._degraded_verification(candidate, exc) for candidate in candidates
            ]

        # 缺 `intercept_unverified` 属性（最小替身/误注入）时按「开关关闭」处理
        intercept = bool(getattr(verifier, "intercept_unverified", False))
        dropped = 0
        if intercept:
            blocked = blocked_keys(verifications)
            kept = [
                (entry, key)
                for entry, key in zip(bibliography, keys, strict=True)
                if key is None or key not in blocked
            ]
            dropped = len(bibliography) - len(kept)
            bibliography = self._reindex_bibliography([entry for entry, _ in kept])
            keys = [key for _, key in kept]

        by_key = {item.reference_key: item for item in verifications}
        for entry, key in zip(bibliography, keys, strict=True):
            verification = by_key.get(key) if key is not None else None
            if verification is None:
                continue
            entry["verification_status"] = verification.verdict.value
            entry["verification_reason"] = verification.reason
            entry["is_retracted"] = verification.is_retracted
            # Issue #31 来源质量：透传到 bibliography，前端据此显示胶囊标签/横幅/角标标红
            entry["quality_flags"] = list(verification.quality_flags)
            entry["source_type"] = verification.source_type
            entry["cited_by_count"] = verification.cited_by_count
            entry["retraction_reason"] = verification.retraction_reason
            entry["retraction_notice_doi"] = verification.retraction_notice_doi

        summary = summarize_verifications(verifications, dropped=dropped, intercepted=intercept)
        return bibliography, summary.model_dump()

    @staticmethod
    def _degraded_verification(
        candidate: ReferenceCandidate, error: Exception
    ) -> ReferenceVerification:
        """核验过程异常 → 降级为「未核验」结论（外部源故障不得惩罚、不得拦截）。"""
        return ReferenceVerification(
            reference_key=candidate.key,
            title=candidate.title,
            verdict=ReferenceVerdict.UNVERIFIED,
            reason=f"核验过程异常，降级为未核验：{error}"[:_MAX_REASON_LENGTH],
        )

    @staticmethod
    def _reindex_bibliography(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """拦截后重新连续编号（index 从 1 开始），并保持 index 在首键位置。"""
        reindexed: list[dict[str, Any]] = []
        for position, entry in enumerate(entries, start=1):
            rest = {key: value for key, value in entry.items() if key != "index"}
            reindexed.append({"index": position, **rest})
        return reindexed

    @staticmethod
    def _trim_review_items(items: list[Any], *, per_item: int, total: int) -> list[dict[str, Any]]:
        """裁剪复盘输入：单项截断 + 总量预算（Issue #22）。

        节点结果全量拼接会把 review prompt 顶到 4.8 万 tokens；复盘只需要
        结论级信息，超出预算的条目降级为占位说明，避免无意义的长输入成本。
        """
        trimmed: list[dict[str, Any]] = []
        used = 0
        for item in items:
            payload = item.model_dump(mode="json") if hasattr(item, "model_dump") else dict(item)
            for key in ("content", "result"):
                value = payload.get(key)
                if isinstance(value, str) and len(value) > per_item:
                    payload[key] = value[:per_item] + "…（已截断）"
            size = len(json.dumps(payload, ensure_ascii=False))
            if used + size > total:
                trimmed.append(
                    {
                        "node_id": str(payload.get("node_id") or ""),
                        "truncated": True,
                        "note": "复盘输入超预算，该条仅保留占位（正文见任务产物）",
                    }
                )
                continue
            used += size
            trimmed.append(payload)
        return trimmed

    async def _polish_literature_review(
        self,
        topic: str,
        results: list[Any],
        validations: list[Any],
        event_stats: dict[str, Any],
    ) -> dict[str, Any]:
        """可选 LLM 润色：失败时静默回退到确定性组装。"""
        # 方法内导入：避免 agents 包与 workflows 包互相导入
        from app.orchestration.workflows.prompts import render_reviewer_prompt, split_prompt

        llm = self.llm
        if llm is None:  # 无 LLM 时直接跳过润色（调用方已做确定性组装）
            return {}

        # 输入裁剪（Issue #22）：节点结果全量拼接实测 47,954 tokens，
        # 单项截断 + 总量预算把复盘输入压到可控范围（正文已在 final_output 里，
        # 复盘只需要结论级信息）。
        prompt = render_reviewer_prompt(
            topic=topic,
            results_json=json.dumps(
                self._trim_review_items(results, per_item=1200, total=24000),
                ensure_ascii=False,
            ),
            validations_json=json.dumps(
                self._trim_review_items(validations, per_item=500, total=6000),
                ensure_ascii=False,
            ),
            event_stats_json=json.dumps(event_stats, ensure_ascii=False),
        )
        # 静态规则进 system：跨任务共享复盘缓存前缀（Issue #22）
        system_text, user_text = split_prompt(prompt)
        try:
            from app.core.config import get_settings
            from app.llm.router import node_type_scope

            # 节点级模型路由（混合处理）：复盘按 "review" 选路
            with node_type_scope("review"):
                response = await llm.chat(
                    [
                        Message(
                            role=MessageRole.SYSTEM,
                            content=system_text or "你是文献综述复盘专家，只输出 JSON。",
                        ),
                        Message(role=MessageRole.USER, content=user_text or prompt),
                    ],
                    temperature=0.2,
                    # 输出上限（Issue #22）：摘要+局限性 JSON，防止长篇复述。
                    # 盲审 Fix 2：摘要要求 200-350 字，JSON 一旦被截断会解析失败并
                    # 退化（旧逻辑用首段冒充摘要），这里给足下限 1000 tokens。
                    max_tokens=max(int(get_settings().llm.max_tokens_reviewer), 1000),
                    # 复盘同样是长输入 + JSON 输出，走专用超时（Issue #18）
                    timeout=get_settings().llm.call_timeout_validation or None,
                )
            payload = json.loads(response.content or "{}")
        except Exception as exc:
            logger.warning("reviewer_polish_failed", error=str(exc))
            return {}
        return payload if isinstance(payload, dict) else {}

    @staticmethod
    def _literature_scores(validations: list[Any]) -> dict[str, float]:
        if not validations:
            return {"citation_traceability": 0.0, "quality": 0.0}
        mean = sum(item.score for item in validations) / len(validations) / 100.0
        score = round(mean, 4)
        return {"citation_traceability": score, "quality": score}

    @staticmethod
    def _first_paragraph(text: str) -> str:
        for line in text.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#") and not stripped.startswith("-"):
                return stripped[:300]
        return ""

    @staticmethod
    def _format_reference_body(entry: dict[str, Any], citation_style: str | None) -> str:
        """按引用样式渲染单条参考文献正文（不含编号与核验标记）。

        设计约束（用户反馈 2026-12-01）：成稿「参考文献」必须按引用格式输出，
        **不得把 source_url 原样拼进 Markdown**（kns.cnki.net 详情链接长达数百字符，
        既不符合 GB/T 7714，也破坏阅读）。因此优先复用 CSL 渲染器；任何异常
        （未知样式、条目缺 title 等）都降级为「题名」纯文本，绝不回退到裸链接。
        """
        title = str(entry.get("title") or entry.get("source_id") or "未命名文献").strip()
        try:
            # 方法内导入：避免编排层在模块加载期依赖 CSL 工具包（与 exporter 同策略）
            from app.tools.csl.models import (
                DEFAULT_STYLE_ID,
                csl_item_from_bibliography_entry,
            )
            from app.tools.csl.renderer import CitationRenderer

            # 不把 source_url 交给 CSL：GB/T 7714 的 CSL 样式遇到 URL 会渲染成
            # ``[J/OL]. https://…``（在线获取路径），正是用户反馈要避免的裸链接。
            # doi.org 形式的 URL 仍要保留 DOI 语义，因此先归一化出 DOI 再剔除 URL。
            sanitized = {
                key: value
                for key, value in entry.items()
                if key not in {"source_url", "url", "URL", "urL", "UrL"}
            }
            raw_url = str(entry.get("source_url") or entry.get("url") or "").strip()
            doi_from_source_url = re.match(
                r"^https?://(?:dx\.)?doi\.org/(?P<doi>.+)$", raw_url, re.IGNORECASE
            )
            if doi_from_source_url and not sanitized.get("doi"):
                sanitized["doi"] = doi_from_source_url.group("doi").strip()

            item = csl_item_from_bibliography_entry(sanitized)
            if item is None:
                return title
            rendered = CitationRenderer().render(
                [item], style_id=citation_style or DEFAULT_STYLE_ID
            )
            if not rendered.entries:
                return title
            # 渲染结果自带 "[n] " 前缀（单条从 1 起）；章节内部统一由 Markdown 列表编号
            body = re.sub(r"^\[\d+\]\s*", "", rendered.entries[0]).strip()
            # 兜底：任何样式仍输出 URL 时直接剔除，避免裸链接再次混入成稿
            if "http://" in body or "https://" in body:
                body = re.sub(r"\s*https?://\S+", "", body)
                body = re.sub(r"(?:\s*[.,;:]){2,}", ".", body)
                body = re.sub(r"\s{2,}", " ", body).strip()
            return body or title
        except Exception as exc:  # 样式不存在 / 条目异常都不得让复盘失败
            logger.warning(
                "reviewer_bibliography_render_failed",
                style=citation_style,
                error=str(exc),
            )
            return title

    @classmethod
    def _bibliography_markdown_lines(
        cls,
        bibliography: list[dict[str, Any]],
        citation_style: str | None,
    ) -> list[str]:
        """渲染「参考文献」章节行：`- [n] 样式化正文` + 核验标记（保持既有编号解析契约）。"""
        lines: list[str] = []
        for entry in bibliography:
            mark = _verification_mark(entry.get("verification_status"), entry.get("is_retracted"))
            body = cls._format_reference_body(entry, citation_style)
            lines.append(f"- [{entry['index']}] {body}{mark}")
        return lines

    @classmethod
    def _compose_review_markdown(
        cls,
        *,
        topic: str,
        abstract: str,
        body: str,
        limitations: list[str],
        bibliography: list[dict[str, Any]],
        reference_verification: dict[str, Any] | None = None,
        citation_style: str | None = None,
    ) -> str:
        """组装复盘 Markdown；注入核验统计时追加 `## 引用核验` 章节与逐行核验标记。"""
        parts = [f"# {topic}"]
        if abstract:
            parts.append(f"## 摘要\n{abstract}")
        if body:
            parts.append(body)
        # 整节都是「（无）」空占位时不输出该章节（与导出侧空局限性清洗同口径）
        limitations = _non_empty_limitations(limitations)
        if limitations:
            parts.append("## 局限性\n" + "\n".join(f"- {item}" for item in limitations))
        if bibliography:
            lines = cls._bibliography_markdown_lines(bibliography, citation_style)
            parts.append("## 参考文献\n" + "\n".join(lines))
        if reference_verification is not None:
            parts.append(f"{_REFERENCE_SECTION}\n{_verification_line(reference_verification)}")
        return "\n\n".join(parts)

    def _compute_stats(self, logs: list[dict[str, Any]]) -> dict[str, Any]:
        """从日志列表计算性能统计指标。"""
        total = len(logs)
        # 按消息类型统计
        by_type: dict[str, int] = {}
        error_count = 0
        agent_set: set[str] = set()

        for entry in logs:
            msg_type = entry.get("message_type", "unknown")
            by_type[msg_type] = by_type.get(msg_type, 0) + 1
            if msg_type == "error":
                error_count += 1
            agent_set.add(entry.get("from_agent", "unknown"))

        success_count = by_type.get("result", 0)
        # 成功率：成功结果数 / (成功+失败)，无数据时为 0
        total_attempts = success_count + error_count
        success_rate = (success_count / total_attempts) if total_attempts > 0 else 0.0

        return {
            "total_logs": total,
            "by_type": by_type,
            "success_count": success_count,
            "error_count": error_count,
            "success_rate": round(success_rate, 4),
            "agents_involved": sorted(agent_set),
        }

    async def _attribute_errors(self, logs: list[dict[str, Any]]) -> dict[str, Any]:
        """LLM 驱动的错误根因分析。

        无 LLM 时降级为规则归因：提取首个错误的 error_type。
        """
        if self.llm is None:
            return self._rule_based_attribution(logs)

        # 仅传入错误相关日志，减少 token 消耗（计算优化）
        error_logs = [e for e in logs if e.get("message_type") == "error"]
        from app.core.config import get_settings

        response = await self.llm.chat(
            [
                Message(role=MessageRole.SYSTEM, content="你是根因分析专家，只输出 JSON。"),
                Message(
                    role=MessageRole.USER,
                    content=_ATTRIBUTION_PROMPT.format(
                        logs=json.dumps(error_logs, ensure_ascii=False)
                    ),
                ),
            ],
            temperature=0.3,
            max_tokens=get_settings().llm.max_tokens_reviewer,
        )
        try:
            return json.loads(response.content or "{}")
        except json.JSONDecodeError:
            logger.warning("reviewer_attribution_parse_failed")
            return self._rule_based_attribution(logs)

    @staticmethod
    def _rule_based_attribution(logs: list[dict[str, Any]]) -> dict[str, Any]:
        """规则归因降级：提取首个错误类型作为根因。"""
        for entry in logs:
            if entry.get("message_type") == "error":
                content = entry.get("content", {})
                return {
                    "root_cause": content.get("error", "未知错误"),
                    "failure_pattern": content.get("error_type", "UNKNOWN"),
                    "improvement": "建议检查错误来源并重试",
                    "confidence": 0.5,
                }
        return {
            "root_cause": "无错误日志",
            "failure_pattern": "NONE",
            "improvement": "",
            "confidence": 1.0,
        }

    @staticmethod
    def _build_summary(stats: dict[str, Any], root_cause: dict[str, Any]) -> str:
        """生成人类可读的复盘摘要。"""
        rate = stats["success_rate"] * 100
        if stats["error_count"] == 0:
            return f"任务执行成功，成功率 {rate:.1f}%，共 {stats['total_logs']} 条日志。"
        cause = root_cause.get("root_cause", "未定位")
        return (
            f"任务存在异常，成功率 {rate:.1f}%，" f"错误 {stats['error_count']} 次，根因：{cause}。"
        )

    async def collect_from(self, source: Callable[[], Awaitable[list[dict[str, Any]]]]) -> None:
        """从外部数据源（如数据库日志表）异步采集日志。

        阶段4+ 可用此方法从 DB 拉取历史日志做批量复盘。
        """
        logs = await source()
        for entry in logs:
            trace_id = entry.get("trace_id", "default")
            self._logs.setdefault(trace_id, []).append(entry)
