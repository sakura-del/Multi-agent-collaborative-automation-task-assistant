from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.agent_flow import worker


def _claude_config() -> SimpleNamespace:
    return SimpleNamespace(
        claude_max_turns=45,
        claude_model="",
        claude_timeout_sec=10,
        claude_invoke_retries=2,
        claude_retry_backoff_sec=1,
    )


def _completed(
    returncode: int, stdout: str = "", stderr: str = ""
) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(["claude"], returncode, stdout, stderr)


def test_invoke_claude_retries_econnreset_then_returns_result() -> None:
    responses = [
        _completed(1, stderr="Connection dropped (ECONNRESET)"),
        _completed(0, stdout=json.dumps({"session_id": "s-1", "result": "fixed"})),
    ]
    with (
        patch.object(worker.subprocess, "run", side_effect=responses) as run,
        patch("time.sleep") as sleep,
    ):
        session_id, result = worker.invoke_claude(
            _claude_config(), Path("/tmp/worktree"), "fix", None
        )

    assert (session_id, result) == ("s-1", "fixed")
    assert run.call_count == 2
    sleep.assert_called_once_with(1)


def test_invoke_claude_does_not_retry_permanent_error() -> None:
    with patch.object(
        worker.subprocess,
        "run",
        return_value=_completed(1, stderr="Invalid API key"),
    ) as run:
        with pytest.raises(RuntimeError, match="Invalid API key"):
            worker.invoke_claude(_claude_config(), Path("/tmp/worktree"), "fix", None)

    assert run.call_count == 1


def test_invoke_claude_error_includes_stdout_when_stderr_is_only_warning() -> None:
    stdout = json.dumps({"is_error": True, "result": "API Error: Connection dropped (ECONNRESET)"})
    response = _completed(
        1,
        stdout=stdout,
        stderr='[claude-code:unrecognized_model] {"model":"deepseek-v4.1-flash"}',
    )
    with patch.object(worker.subprocess, "run", return_value=response):
        with pytest.raises(RuntimeError) as exc_info:
            worker.invoke_claude(_claude_config(), Path("/tmp/worktree"), "fix", None)

    assert "Connection dropped (ECONNRESET)" in str(exc_info.value)
    assert "unrecognized_model" in str(exc_info.value)


class _FakeStore:
    def __init__(self, task: dict[str, object], recent_failures: int) -> None:
        self.task = task
        self.recent_failures = recent_failures
        self.recorded_failures: list[tuple[int, int]] = []

    def get_task(self, issue_number: int) -> dict[str, object]:
        return self.task

    def verify_epoch(self, issue_number: int, epoch: int) -> bool:
        return True

    def update_fields(self, issue_number: int, **fields: object) -> None:
        self.task.update(fields)

    def record_worker_failure(self, issue_number: int, epoch: int) -> None:
        self.recorded_failures.append((issue_number, epoch))

    def count_recent_failures(self, issue_number: int, window_hours: int) -> int:
        return self.recent_failures


def test_execute_worker_fuses_instead_of_releasing_at_failure_limit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    cfg = SimpleNamespace(
        repo_root=tmp_path,
        db_path=tmp_path / "state.db",
        ensure_dirs=lambda: None,
        failure_window_hours=6,
        max_failed_attempts=3,
    )
    task = {
        "worktree_path": str(tmp_path / "issue-139-e2"),
        "branch_name": "fix/issue-139",
        "session_id": None,
        "fix_rounds": 0,
        "pr_number": None,
    }
    store = _FakeStore(task, recent_failures=3)
    transition_failed = Mock()
    transition_released = Mock()

    monkeypatch.setattr(worker, "Config", lambda: cfg)
    monkeypatch.setattr(worker, "TaskStore", lambda _path: store)
    monkeypatch.setattr(
        worker,
        "get_issue_detail",
        lambda _repo, _issue: {"title": "reliability", "body": "test", "labels": []},
    )
    monkeypatch.setattr(
        worker,
        "invoke_claude",
        Mock(side_effect=RuntimeError("Connection dropped (ECONNRESET)")),
    )
    monkeypatch.setattr(worker, "transition_failed", transition_failed, raising=False)
    monkeypatch.setattr(worker, "transition_released", transition_released)

    with pytest.raises(RuntimeError, match="ECONNRESET"):
        worker.execute_worker("fix", 139, 2)

    assert store.recorded_failures == [(139, 2)]
    transition_failed.assert_called_once()
    transition_released.assert_not_called()
