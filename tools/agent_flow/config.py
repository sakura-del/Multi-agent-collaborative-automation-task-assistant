from __future__ import annotations

import os
import subprocess
from dataclasses import dataclass, field
from pathlib import Path


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return int(raw) if raw else default


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _detect_repo_root() -> Path:
    configured = os.environ.get("AGENT_REPO_ROOT")
    if configured:
        return Path(configured).resolve()
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
        if out:
            return Path(out).resolve()
    except (OSError, subprocess.CalledProcessError):
        pass
    return Path.cwd().resolve()


@dataclass(frozen=True)
class Config:
    repo_root: Path = field(default_factory=_detect_repo_root)
    # 以下三个目录留 None 时在 __post_init__ 里按 repo_root 推导（也支持环境变量覆盖）
    runtime_dir: Path | None = None
    worktree_root: Path | None = None

    poll_interval_sec: int = field(default_factory=lambda: _env_int("AGENT_POLL_INTERVAL", 60))
    max_concurrent_workers: int = field(default_factory=lambda: _env_int("AGENT_MAX_WORKERS", 2))

    lease_duration_sec: int = field(default_factory=lambda: _env_int("AGENT_LEASE_SEC", 5400))       # 90 min
    grace_duration_sec: int = field(default_factory=lambda: _env_int("AGENT_GRACE_SEC", 1800))       # 30 min
    claude_timeout_sec: int = field(default_factory=lambda: _env_int("AGENT_CLAUDE_TIMEOUT", 5100))   # 85 min
    claude_max_turns: int = field(default_factory=lambda: _env_int("AGENT_CLAUDE_MAX_TURNS", 45))
    claude_model: str = field(default_factory=lambda: os.environ.get("AGENT_CLAUDE_MODEL", ""))       # 留空使用默认模型
    # 网关经共享代理，长会话偶发 ECONNRESET：claude 退出后按整次调用重试
    claude_invoke_retries: int = field(default_factory=lambda: _env_int("AGENT_CLAUDE_INVOKE_RETRIES", 2))
    claude_retry_backoff_sec: int = field(default_factory=lambda: _env_int("AGENT_CLAUDE_RETRY_BACKOFF", 30))

    max_local_gate_retries: int = field(default_factory=lambda: _env_int("AGENT_LOCAL_RETRIES", 2))
    max_pr_fix_rounds: int = field(default_factory=lambda: _env_int("AGENT_MAX_PR_FIX_ROUNDS", 3))
    # 连续失败熔断：同一 Issue 在窗口期内失败达到次数上限后不再退回待认领池，直接置 status:failed
    max_failed_attempts: int = field(default_factory=lambda: _env_int("AGENT_MAX_FAILED_ATTEMPTS", 3))
    failure_window_hours: int = field(default_factory=lambda: _env_int("AGENT_FAILURE_WINDOW_HOURS", 6))
    pr_debounce_sec: int = field(default_factory=lambda: _env_int("AGENT_PR_DEBOUNCE_SEC", 240))
    max_open_ci_issues: int = field(default_factory=lambda: _env_int("AGENT_MAX_OPEN_CI_ISSUES", 3))
    # 只处理该时间窗内产生的 main CI 失败，避免历史陈旧失败被批量开单
    ci_lookback_hours: int = field(default_factory=lambda: _env_int("AGENT_CI_LOOKBACK_HOURS", 72))
    auto_claim_ci_issues: bool = field(default_factory=lambda: _env_bool("AGENT_AUTO_CLAIM_CI", False))
    mark_pr_ready_on_green: bool = field(default_factory=lambda: _env_bool("AGENT_MARK_PR_READY", False))

    # 机器人自身账号；留空时所有 Assignee 都视为人工领地
    bot_github_login: str = field(default_factory=lambda: os.environ.get("AGENT_BOT_LOGIN", ""))
    # 按并发槽位隔离测试数据库与端口；模板必须包含 {slot}
    db_url_template: str = field(default_factory=lambda: os.environ.get("AGENT_DB_URL_TEMPLATE", ""))
    port_base: int = field(default_factory=lambda: _env_int("AGENT_PORT_BASE", 21000))
    worktree_init_cmd: str = field(default_factory=lambda: os.environ.get("AGENT_WORKTREE_INIT_CMD", ""))
    # 留空时仅用 --strict-mcp-config 屏蔽全局交互式 MCP 配置
    claude_mcp_config: str = field(default_factory=lambda: os.environ.get("AGENT_CLAUDE_MCP_CONFIG", ""))
    log_retention_days: int = field(default_factory=lambda: _env_int("AGENT_LOG_RETENTION_DAYS", 14))

    # 本仓库（FastAPI + Vue3）的质量门禁：worktree 依赖由 scripts/agent-env.sh 符号链接注入
    test_cmd: str = field(default_factory=lambda: os.environ.get("AGENT_TEST_CMD", "bash scripts/agent-gate.sh"))
    docs_cmd: str = field(default_factory=lambda: os.environ.get("AGENT_DOCS_CMD", "bash scripts/agent-docs.sh"))

    def __post_init__(self) -> None:
        object.__setattr__(self, "repo_root", Path(self.repo_root).resolve())
        runtime = self.runtime_dir or os.environ.get("AGENT_RUNTIME_DIR") or str(self.repo_root / ".agent-flow")
        worktree = self.worktree_root or os.environ.get("AGENT_WORKTREE_ROOT") or str(self.repo_root.parent / "agent-worktrees")
        object.__setattr__(self, "runtime_dir", Path(runtime).expanduser().resolve())
        object.__setattr__(self, "worktree_root", Path(worktree).expanduser().resolve())

    @property
    def db_path(self) -> Path:
        return self.runtime_dir / "state.db"

    @property
    def logs_dir(self) -> Path:
        return self.runtime_dir / "logs"

    def ensure_dirs(self) -> None:
        self.runtime_dir.mkdir(parents=True, exist_ok=True)
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.worktree_root.mkdir(parents=True, exist_ok=True)
