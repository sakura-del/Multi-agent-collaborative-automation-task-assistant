"""定向重规划指令注入与清除回归测试（Issue #148 尾项）。"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.orchestration.contracts import TaskStatus
from app.orchestration.services.task_execution import TaskExecution


def _build_task(config: dict[str, object] | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        title="多智能体文献综述测试主题",
        task_type="literature_review",
        plan_version=1,
        plan={"version": 1},
        config=config or {"keywords": ["LLM", "review"]},
        completed_at=None,
    )


def test_requirement_appends_replan_instructions_and_truncates() -> None:
    """config 含 replan_instructions 时应拼入规划需求且截断至 500 字符。"""
    long_note = "增加消融实验对比" + ("X" * 600)
    task = _build_task({"keywords": ["RAG"], "replan_instructions": long_note})

    req = TaskExecution._requirement(task)  # type: ignore[arg-type]

    assert "重新规划调整要求：增加消融实验对比" in req
    prefix = "重新规划调整要求："
    after = req.split(prefix, 1)[1]
    assert len(after) == 500


@pytest.mark.asyncio
async def test_control_replan_persists_and_clears_instructions() -> None:
    """_control_replan 带 instructions 写入 config，不带时清除旧指令。"""
    service = object.__new__(TaskExecution)
    service._append_event = AsyncMock(return_value="evt")  # type: ignore[method-assign]
    session = SimpleNamespace(execute=AsyncMock())
    repo = SimpleNamespace(transition=AsyncMock())

    task = _build_task({"keywords": ["RAG"]})
    event1 = await service._control_replan(
        session,
        repo,  # type: ignore[arg-type]
        task,  # type: ignore[arg-type]
        TaskStatus.WAITING_APPROVAL,
        {"instructions": "  请重点增加近三年中文综述方法对比  "},
    )
    assert event1 == "evt"
    assert task.config["replan_instructions"] == "请重点增加近三年中文综述方法对比"
    assert service._append_event.await_args.kwargs["payload"]["has_instructions"] is True

    # 再次无要求重规划应清除旧 instructions，避免污染下一轮规划
    await service._control_replan(
        session,
        repo,  # type: ignore[arg-type]
        task,  # type: ignore[arg-type]
        TaskStatus.WAITING_APPROVAL,
        None,
    )
    assert "replan_instructions" not in task.config
    assert service._append_event.await_args.kwargs["payload"]["has_instructions"] is False
