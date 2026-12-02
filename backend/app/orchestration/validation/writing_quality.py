"""写作质量确定性检查：拦截逐篇流水账与机器味残留（0 LLM 成本）。

背景（paper quality v2）：`write` 节点历史上把同一批证据逐篇转述，形成
「A（2024）做了……B（2025）做了……」式流水账，并在无证据处留下
「模型推断」机器标签。两类坏味道都可以用纯正则确定性识别，因此放进
校验层作为确定性闸门：命中即让该节点按既有 `validation_feedback` 机制重写，
不额外增加 LLM 调用成本。
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# 匹配句首「张三等（2025）」「Luo Shunan 等 (2025)」「例如，潘彤（2025）」
_AUTHOR_YEAR_LEAD_RE = re.compile(
    r"^(?:此外[，,]\s*|例如[，,]\s*|另外[，,]\s*)?"
    r"[\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z\s·.-]{1,24}(?:等\s*)?[（(]\s*(?:19|20)\d{2}\s*[）)]"
)
_ROBOT_TAG_RE = re.compile(r"模型推断|AI\s*推测")

#: 连续多少句以「作者(年份)」开头即判定为逐篇流水账。
LAUNDRY_LIST_THRESHOLD = 4


@dataclass(frozen=True)
class WritingQualityAudit:
    """写作质量审计结论。"""

    passed: bool
    laundry_list_streak: int
    has_robot_tag: bool
    feedback: str


def audit_writing_quality(content: str) -> WritingQualityAudit:
    """检查是否存在连续 >=4 句逐篇罗列或内部机器标签。"""
    has_robot = bool(_ROBOT_TAG_RE.search(content or ""))
    sentences = [
        sentence.strip()
        for sentence in re.split(r"[。！？\n]+", content or "")
        if len(sentence.strip()) >= 12 and not sentence.strip().startswith(("#", "|", "-"))
    ]
    max_streak = 0
    current = 0
    for sentence in sentences:
        if _AUTHOR_YEAR_LEAD_RE.match(sentence):
            current += 1
            max_streak = max(max_streak, current)
        else:
            current = 0

    issues: list[str] = []
    if max_streak >= LAUNDRY_LIST_THRESHOLD:
        issues.append(
            f"检测到连续 {max_streak} 句按「作者(年份)」逐篇流水账罗列，"
            "请按技术流派或性能维度合并重写为横向对比评述"
        )
    if has_robot:
        issues.append("正文中出现「模型推断」等机器标签，请改为规范学术表述说明研究空白")

    return WritingQualityAudit(
        passed=not issues,
        laundry_list_streak=max_streak,
        has_robot_tag=has_robot,
        feedback="；".join(issues),
    )


__all__ = ["LAUNDRY_LIST_THRESHOLD", "WritingQualityAudit", "audit_writing_quality"]
