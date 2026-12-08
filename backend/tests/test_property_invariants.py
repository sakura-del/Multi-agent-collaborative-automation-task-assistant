"""确定性核心算法的属性测试（Property-Based Testing / Hypothesis）。

聚焦 VeriPaper 最怕边界脏数据的纯函数核心：
1. BibTeX 作者解析（`_parse_bibtex_authors`）：任意 Unicode/标点输入不崩、
   机构花括号 `{...}` 保持 literal、标准 `Last, First and ...` 拆分数量与内容守恒；
2. 引用编号全局重映射（`_renumber_citations`）：空映射恒等、恒等映射不变、
   双射映射保持 `[E#]` 数量与精确对应且不篡改非引用文本。
"""

from __future__ import annotations

import re

from hypothesis import given, settings
from hypothesis import strategies as st

from app.orchestration.agents.reviewer import _renumber_citations
from app.tools.csl.importers import _parse_bibtex_authors

# 安全拉丁人名片段（首字母大写，规避 CSL 全大写规范化与 CJK literal 规则）
_SAFE_NAME_PART = st.from_regex(r"[A-Z][a-z]{1,12}", fullmatch=True).filter(
    lambda s: "and" not in s.lower()
)

# 安全机构名（不含花括号与换行）
_SAFE_ORG_NAME = st.text(
    alphabet=st.characters(
        whitelist_categories=("L", "Nd"),
        whitelist_characters=" -_",
        blacklist_characters="{}",
    ),
    min_size=1,
    max_size=32,
).filter(lambda s: s.strip() != "")


class TestBibtexAuthorProperties:
    @given(raw=st.text(min_size=0, max_size=120))
    @settings(max_examples=80, deadline=None)
    def test_never_crashes_on_arbitrary_unicode(self, raw: str) -> None:
        names = _parse_bibtex_authors(raw)
        assert isinstance(names, list)
        for item in names:
            assert (item.literal or item.family or item.given) is not None

    @given(
        pairs=st.lists(
            st.tuples(_SAFE_NAME_PART, _SAFE_NAME_PART),
            min_size=1,
            max_size=6,
        )
    )
    @settings(max_examples=60, deadline=None)
    def test_last_first_and_roundtrip_count_and_fields(self, pairs: list[tuple[str, str]]) -> None:
        raw = " and ".join(f"{last}, {first}" for last, first in pairs)
        parsed = _parse_bibtex_authors(raw)
        assert len(parsed) == len(pairs)
        for (expected_last, expected_first), item in zip(pairs, parsed, strict=True):
            assert item.family == expected_last.strip()
            assert item.given == expected_first.strip()

    @given(org=_SAFE_ORG_NAME)
    @settings(max_examples=50, deadline=None)
    def test_braced_institution_preserved_as_literal(self, org: str) -> None:
        parsed = _parse_bibtex_authors("{" + org + "}")
        assert len(parsed) == 1
        assert parsed[0].literal == org.strip()


class TestCitationRenumberingProperties:
    @given(
        text=st.text(min_size=0, max_size=200),
        node_id=st.text(min_size=1, max_size=12),
    )
    @settings(max_examples=60, deadline=None)
    def test_empty_mapping_is_identity(self, text: str, node_id: str) -> None:
        assert _renumber_citations(text, node_id, {}) == text

    @given(
        indices=st.lists(st.integers(min_value=1, max_value=30), min_size=1, max_size=10),
        offset=st.integers(min_value=1, max_value=50),
    )
    @settings(max_examples=60, deadline=None)
    def test_bijective_mapping_preserves_marker_count_and_order(
        self, indices: list[int], offset: int
    ) -> None:
        node_id = "n_prop"
        unique_locals = sorted(set(indices))
        mapping = {(node_id, local_i): local_i + offset for local_i in unique_locals}
        content = " ".join(f"证据[E{i}]" for i in indices)

        rewritten = _renumber_citations(content, node_id, mapping)
        found = [int(m) for m in re.findall(r"\[E(\d+)\]", rewritten)]
        expected = [i + offset for i in indices]
        assert found == expected

    @given(
        plain=st.text(
            alphabet=st.characters(blacklist_characters="[]"),
            min_size=0,
            max_size=120,
        )
    )
    @settings(max_examples=50, deadline=None)
    def test_text_without_brackets_is_never_modified(self, plain: str) -> None:
        mapping = {("n1", 1): 99, ("n1", 2): 100}
        assert _renumber_citations(plain, "n1", mapping) == plain
