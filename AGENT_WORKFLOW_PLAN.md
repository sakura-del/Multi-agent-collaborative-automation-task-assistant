# 单机集中调度 Claude Code 自动化研发状态机实施方案

## 0. 给 AI 编码助手的执行约束（必读）

1. **隔离原则**：所有调度器与状态机代码统一放置在 `tools/agent_flow/`，门禁脚本放置在 `scripts/check-escalation.sh`，**严禁修改仓库现有业务源码与既有 CI 逻辑**。
2. **零外部依赖**：Python 代码仅使用 Python 3.11+ 标准库（`sqlite3`、`subprocess`、`json`、`os`、`signal`、`pathlib` 等），通过宿主机已认证的 `gh` CLI 与 `claude` CLI 交互。
3. **物理权限边界**：
   - Claude Code 子进程仅授予本地文件读写、受限测试命令及 `gh issue create`（用于途中发现无关 Bug 另提新单）。
   - **严禁**向 Claude Code 暴露 `git push`、`gh pr create`、`gh pr merge` 权限；代码推送与提 Draft PR 必须由外层 `worker.py` 在硬门禁全绿且租约 `epoch` 校验通过后执行。
   - **绝不自动 Merge**：系统终点为 CI 全绿后通知人工 Review，任何代码路径均不得调用 `gh pr merge`。
4. **交付验收要求**：完成文件创建后，必须依次运行第 8 节中的语法静态检查、门禁脚本单元测试与 `--dry-run` 巡检验证。

---

## 1. 目录结构与状态标签协议

### 1.1 目标文件清单

```text
.
├── CLAUDE.md                        # 追加 Agent 编码边界规则（若已存在则增量合并）
├── .gitignore                       # 忽略本地状态库、日志与会话交接临时文件
├── scripts/
│   └── check-escalation.sh          # Pre-PR 硬门禁脚本（>8 文件、保护目录、Nix Hash、测试）
└── tools/
    └── agent_flow/
        ├── __init__.py
        ├── config.py                # 环境变量与仓库命令配置
        ├── db.py                    # SQLite WAL 状态机与原子租约操作
        ├── gh_client.py             # GitHub REST/GraphQL 封装与结构化评论协议
        ├── worker.py                # 独立进程组运行的 Claude Code Headless 执行器
        └── daemon.py                # L0 非阻塞轮询守护进程（60s Tick）

```

### 1.2 GitHub Label 协议

* **互斥状态标签**（由 L0 维护）：
* `status:triage`：人工新提单或 `main` CI 红灯自动建单初始态
* `status:claim-ready`：允许 L0 认领的待办池（对应 `Open` 可认领态）
* `status:claimed`：Agent 执行中（90min 软租约）
* `status:warned`：租约超时预警（30min 宽限期）
* `status:pr-opened`：已提 Draft PR，处于 CI / CodeRabbit 闭环修复阶段
* `status:needs-decision`：触发越权门禁或连续 3 轮修复失败，挂起等待人工拍板


* **人工豁免标签**（人工拍板移除 `status:needs-decision` 时按需附加）：
* `allow:large-diff`：豁免 `>8` 个修改文件限制
* `allow:docs`：允许修改 `docs/` 或 `contracts/`
* `allow:nix`：豁免 `.nix` 文件未检测到 Hash 字段变更的拦截



---

## 2. 仓库规则与忽略配置

### 2.1 `.gitignore` 追加项

```gitignore
# Agent Flow runtime artifacts
.agent-flow/
.agent-handoff.md
.agent-feedback.md

```

### 2.2 `CLAUDE.md` 追加段落

```markdown
## Autonomous Issue Repair Rules (Headless Mode)

1. **最小根因修复**：仅修复当前 Issue 描述的根因，禁止顺手格式化无关文件或跨模块重构。
2. **途中无关 Bug 分流**：排查途中若发现与当前 Issue 无关的 Bug，必须调用 `gh issue create --label "bug,status:triage" --title "..." --body "..."` 另开新单，严禁在当前分支顺带修改。
3. **升级汇报协议**：
   - 若确认必须修改 `docs/`、`contracts/`、改动超过 8 个文件（且当前未获豁免），或需要产品/UI 拍板，请停止越界修改，在最终回复首行输出：`NEEDS_DECISION: <具体原因与建议方案>`。
   - 若确认环境缺失或任务无法由自动化完成需主动放弃，在最终回复首行输出：`RELEASED: <具体原因>`。
4. **Nix 依赖规范**：修改任何 `.nix` 依赖声明时，必须同步更新对应的 `hash` / `sha256` / `narHash`。

```

---

## 3. 硬门禁脚本：`scripts/check-escalation.sh`

创建后需执行 `chmod +x scripts/check-escalation.sh`。退出码约定：`0` 通过，`42` 触发升级（转 `NeedsDecision`），其他非 `0` 为质量测试未过（允许原会话本地重试）。

```bash
#!/usr/bin/env bash
set -euo pipefail

BASE_REF="${BASE_REF:-origin/main}"
ALLOW_FLAGS="${ALLOW_FLAGS:-}"
TEST_CMD="${AGENT_TEST_CMD:-go test -race ./...}"
DOCS_CMD="${AGENT_DOCS_CMD:-make docscheck}"
MAX_FILES="${AGENT_MAX_FILES:-8}"

# 排除本地临时交接文件后统计相对 origin/main 的变更文件
CHANGED_FILES=$(git diff --name-only "${BASE_REF}...HEAD" | grep -vE '^\.agent-(handoff|feedback)\.md$' || true)
FILE_COUNT=$(printf "%s\n" "$CHANGED_FILES" | sed '/^$/d' | wc -l | tr -d ' ')

if [ "$FILE_COUNT" -eq 0 ]; then
  echo "ERR_NO_CHANGES: 当前分支相对于 ${BASE_REF} 没有任何有效提交"
  exit 10
fi

# 1. 修改文件数量门禁 (>8 文件)
if [ "$FILE_COUNT" -gt "$MAX_FILES" ] && [[ "$ALLOW_FLAGS" != *"allow:large-diff"* ]]; then
  echo "ESCALATION: 修改文件数 (${FILE_COUNT}) 超过上限 (${MAX_FILES})。如需放行请添加标签 allow:large-diff"
  printf "变更清单:\n%s\n" "$CHANGED_FILES"
  exit 42
fi

# 2. 受保护目录门禁 (docs/ 与 contracts/)
if printf "%s\n" "$CHANGED_FILES" | grep -qE '^(docs|contracts)/'; then
  if [[ "$ALLOW_FLAGS" != *"allow:docs"* ]]; then
    echo "ESCALATION: 触碰受保护目录 docs/ 或 contracts/。如需放行请添加标签 allow:docs"
    exit 42
  fi
fi

# 3. Nix Hash 完整性门禁
if printf "%s\n" "$CHANGED_FILES" | grep -qE '\.nix$'; then
  if ! git diff "${BASE_REF}...HEAD" -- '*.nix' | grep -qE '^\+.*(sha256|hash|narHash)'; then
    if [[ "$ALLOW_FLAGS" != *"allow:nix"* ]]; then
      echo "ESCALATION: 修改了 .nix 文件但未检测到新增/更新 hash 字段。如确认无需更新请添加标签 allow:nix"
      exit 42
    fi
  fi
fi

# 4. 质量与文档一致性测试 (-race + docscheck)
echo "[Gate] Running test command: ${TEST_CMD}"
bash -c "${TEST_CMD}"

echo "[Gate] Running docs check command: ${DOCS_CMD}"
bash -c "${DOCS_CMD}"

echo "GATE_PASSED"

```

---

## 4. 配置与 SQLite 状态层

### 4.1 `tools/agent_flow/config.py`

```python
from __future__ import annotations
import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Config:
    repo_root: Path = Path(os.environ.get("AGENT_REPO_ROOT", Path.cwd())).resolve()
    runtime_dir: Path = Path(
        os.environ.get("AGENT_RUNTIME_DIR", Path.cwd() / ".agent-flow")
    ).resolve()
    worktree_root: Path = Path(
        os.environ.get("AGENT_WORKTREE_ROOT", Path.cwd().parent / "agent-worktrees")
    ).resolve()

    poll_interval_sec: int = int(os.environ.get("AGENT_POLL_INTERVAL", "60"))
    max_concurrent_workers: int = int(os.environ.get("AGENT_MAX_WORKERS", "2"))

    lease_duration_sec: int = int(os.environ.get("AGENT_LEASE_SEC", "5400"))       # 90 min
    grace_duration_sec: int = int(os.environ.get("AGENT_GRACE_SEC", "1800"))       # 30 min
    claude_timeout_sec: int = int(os.environ.get("AGENT_CLAUDE_TIMEOUT", "5100"))  # 85 min
    claude_max_turns: int = int(os.environ.get("AGENT_CLAUDE_MAX_TURNS", "45"))
    claude_model: str = os.environ.get("AGENT_CLAUDE_MODEL", "")                   # 留空使用默认模型

    max_local_gate_retries: int = int(os.environ.get("AGENT_LOCAL_RETRIES", "2"))
    max_pr_fix_rounds: int = int(os.environ.get("AGENT_MAX_PR_FIX_ROUNDS", "3"))
    pr_debounce_sec: int = int(os.environ.get("AGENT_PR_DEBOUNCE_SEC", "240"))     # 等待 CodeRabbit 落评窗口
    max_open_ci_issues: int = int(os.environ.get("AGENT_MAX_OPEN_CI_ISSUES", "3"))
    auto_claim_ci_issues: bool = os.environ.get("AGENT_AUTO_CLAIM_CI", "false").lower() == "true"
    mark_pr_ready_on_green: bool = os.environ.get("AGENT_MARK_PR_READY", "false").lower() == "true"

    test_cmd: str = os.environ.get("AGENT_TEST_CMD", "go test -race ./...")
    docs_cmd: str = os.environ.get("AGENT_DOCS_CMD", "make docscheck")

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

```

### 4.2 `tools/agent_flow/db.py`

```python
from __future__ import annotations
import json
import os
import signal
import sqlite3
import time
from pathlib import Path
from typing import Any

SCHEMA_SQL = """
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;

CREATE TABLE IF NOT EXISTS issue_tasks (
    issue_number        INTEGER PRIMARY KEY,
    status              TEXT NOT NULL,          -- CLAIMED | WARNED | PR_OPENED | NEEDS_DECISION | RELEASED | CLOSED
    epoch               INTEGER NOT NULL DEFAULT 1,
    worker_pgid         INTEGER,                -- 独立进程组 ID，用于强杀整棵子进程树
    session_id          TEXT,                   -- Claude Code session_id
    worktree_path       TEXT NOT NULL,
    branch_name         TEXT NOT NULL,
    pr_number           INTEGER,
    last_handled_sha    TEXT,                   -- 已完成聚合判定或已触发修复的 PR Commit SHA
    green_notified_sha  TEXT,                   -- 已发送全绿通知的 SHA（防重复评论）
    fix_rounds          INTEGER NOT NULL DEFAULT 0,
    allow_flags         TEXT NOT NULL DEFAULT '[]',
    claimed_at          INTEGER NOT NULL,
    warned_at           INTEGER,
    needs_decision_at   INTEGER,
    lease_until         INTEGER NOT NULL,
    takeover_at         INTEGER,
    updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ci_incidents (
    fingerprint         TEXT PRIMARY KEY,
    issue_number        INTEGER NOT NULL,
    last_run_id         INTEGER NOT NULL,
    created_at          INTEGER NOT NULL
);
"""


def connect_db(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), timeout=10.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA_SQL)
    return conn


def is_pgid_alive(pgid: int | None) -> bool:
    if not pgid or pgid <= 0:
        return False
    try:
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def kill_worker_pgid(pgid: int | None) -> None:
    """强杀旧会话整个进程组（含 worker.py、claude 及测试子进程），消除脑裂"""
    if not is_pgid_alive(pgid):
        return
    assert pgid is not None
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    deadline = time.time() + 4.0
    while time.time() < deadline:
        if not is_pgid_alive(pgid):
            return
        time.sleep(0.2)
    try:
        os.killpg(pgid, signal.SIGKILL)
    except ProcessLookupError:
        pass


class TaskStore:
    def __init__(self, db_path: Path):
        self.conn = connect_db(db_path)

    def get_task(self, issue_number: int) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM issue_tasks WHERE issue_number = ?", (issue_number,)
        ).fetchone()
        return dict(row) if row else None

    def list_by_statuses(self, statuses: tuple[str, ...]) -> list[dict[str, Any]]:
        placeholders = ",".join("?" for _ in statuses)
        rows = self.conn.execute(
            f"SELECT * FROM issue_tasks WHERE status IN ({placeholders})", statuses
        ).fetchall()
        return [dict(r) for r in rows]

    def count_running_workers(self) -> int:
        rows = self.conn.execute(
            "SELECT issue_number, worker_pgid FROM issue_tasks WHERE worker_pgid IS NOT NULL"
        ).fetchall()
        alive = 0
        for r in rows:
            if is_pgid_alive(r["worker_pgid"]):
                alive += 1
            else:
                self.conn.execute(
                    "UPDATE issue_tasks SET worker_pgid = NULL WHERE issue_number = ?",
                    (r["issue_number"],),
                )
        return alive

    def try_claim_issue(
        self,
        issue_number: int,
        worktree_root: Path,
        allow_flags: list[str],
        lease_sec: int,
    ) -> dict[str, Any] | None:
        """使用 BEGIN IMMEDIATE 事务原子抢锁"""
        now = int(time.time())
        self.conn.execute("BEGIN IMMEDIATE")
        try:
            existing = self.get_task(issue_number)
            if existing and existing["status"] in ("CLAIMED", "WARNED", "PR_OPENED", "NEEDS_DECISION"):
                self.conn.execute("ROLLBACK")
                return None

            epoch = (existing["epoch"] + 1) if existing else 1
            branch = f"fix/issue-{issue_number}"
            wt_path = str((worktree_root / f"issue-{issue_number}-e{epoch}").resolve())

            self.conn.execute(
                """
                INSERT INTO issue_tasks (
                    issue_number, status, epoch, worker_pgid, session_id,
                    worktree_path, branch_name, pr_number, last_handled_sha,
                    green_notified_sha, fix_rounds, allow_flags,
                    claimed_at, warned_at, needs_decision_at, lease_until, takeover_at, updated_at
                ) VALUES (?, 'CLAIMED', ?, NULL, NULL, ?, ?, NULL, NULL, NULL, 0, ?, ?, NULL, NULL, ?, NULL, ?)
                ON CONFLICT(issue_number) DO UPDATE SET
                    status = 'CLAIMED',
                    epoch = excluded.epoch,
                    worker_pgid = NULL,
                    session_id = NULL,
                    worktree_path = excluded.worktree_path,
                    branch_name = excluded.branch_name,
                    fix_rounds = 0,
                    allow_flags = excluded.allow_flags,
                    claimed_at = excluded.claimed_at,
                    warned_at = NULL,
                    needs_decision_at = NULL,
                    lease_until = excluded.lease_until,
                    takeover_at = NULL,
                    updated_at = excluded.updated_at
                """,
                (
                    issue_number,
                    epoch,
                    wt_path,
                    branch,
                    json.dumps(allow_flags),
                    now,
                    now + lease_sec,
                    now,
                ),
            )
            self.conn.execute("COMMIT")
            return self.get_task(issue_number)
        except Exception:
            self.conn.execute("ROLLBACK")
            raise

    def verify_epoch(self, issue_number: int, expected_epoch: int) -> bool:
        task = self.get_task(issue_number)
        if not task:
            return False
        return (
            task["epoch"] == expected_epoch
            and task["status"] not in ("RELEASED", "CLOSED")
        )

    def update_fields(self, issue_number: int, **fields: Any) -> None:
        if not fields:
            return
        fields["updated_at"] = int(time.time())
        cols = ", ".join(f"{k} = ?" for k in fields)
        vals = list(fields.values()) + [issue_number]
        self.conn.execute(f"UPDATE issue_tasks SET {cols} WHERE issue_number = ?", vals)

```

---

## 5. GitHub CLI / GraphQL 交互封装：`tools/agent_flow/gh_client.py`

```python
from __future__ import annotations
import hashlib
import json
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

STATUS_LABELS = {
    "status:triage",
    "status:claim-ready",
    "status:claimed",
    "status:warned",
    "status:pr-opened",
    "status:needs-decision",
}

REQUIRED_LABELS = {
    "status:triage": "D4C5F9",
    "status:claim-ready": "0E8A16",
    "status:claimed": "1D76DB",
    "status:warned": "FBCA04",
    "status:pr-opened": "5319E7",
    "status:needs-decision": "D93F0B",
    "ci-broken": "B60205",
    "allow:large-diff": "C2E0C6",
    "allow:docs": "C2E0C6",
    "allow:nix": "C2E0C6",
}


def run_gh(args: list[str], cwd: Path, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["gh", *args],
        cwd=cwd,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=check,
    )


def ensure_labels(repo_root: Path) -> None:
    for name, color in REQUIRED_LABELS.items():
        run_gh(["label", "create", name, "--color", color, "--force"], cwd=repo_root, check=False)


def parse_iso_ts(iso_str: str | None) -> int:
    if not iso_str:
        return 0
    dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
    return int(dt.timestamp())


def extract_allow_flags(labels: list[str]) -> list[str]:
    return sorted(lb for lb in labels if lb.startswith("allow:"))


def set_issue_status_label(repo_root: Path, issue_number: int, target_label: str | None, current_labels: list[str] | None = None) -> None:
    if current_labels is None:
        info = get_issue_detail(repo_root, issue_number)
        current_labels = [lb["name"] for lb in info.get("labels", [])]

    to_remove = [lb for lb in current_labels if lb in STATUS_LABELS and lb != target_label]
    cmd = ["issue", "edit", str(issue_number)]
    for lb in to_remove:
        cmd.extend(["--remove-label", lb])
    if target_label and target_label not in current_labels:
        cmd.extend(["--add-label", target_label])
    if len(cmd) > 3:
        run_gh(cmd, cwd=repo_root, check=False)


def post_fsm_comment(repo_root: Path, issue_number: int, human_text: str, meta: dict[str, Any]) -> None:
    meta_json = json.dumps(meta, ensure_ascii=False, separators=(",", ":"))
    body = f"{human_text}\n\n<!-- agent-fsm: {meta_json} -->"
    run_gh(["issue", "comment", str(issue_number), "--body", body], cwd=repo_root, check=False)


def list_claim_ready_issues(repo_root: Path) -> list[dict[str, Any]]:
    res = run_gh(
        [
            "issue", "list",
            "--state", "open",
            "--label", "status:claim-ready",
            "--limit", "20",
            "--json", "number,title,body,labels,createdAt",
        ],
        cwd=repo_root,
    )
    items = json.loads(res.stdout or "[]")
    items.sort(key=lambda x: x["number"])
    return items


def get_issue_detail(repo_root: Path, issue_number: int) -> dict[str, Any]:
    res = run_gh(
        [
            "issue", "view", str(issue_number),
            "--json", "number,state,title,body,labels,comments,updatedAt",
        ],
        cwd=repo_root,
    )
    return json.loads(res.stdout)


def latest_non_bot_comment_ts(issue_detail: dict[str, Any]) -> tuple[int, str]:
    """获取最近一条非 L0 状态机评论的时间戳与正文（用于检测宽限期回复或人工拍板意见）"""
    latest_ts = 0
    latest_body = ""
    for c in issue_detail.get("comments", []):
        body = c.get("body", "")
        if "<!-- agent-fsm:" in body:
            continue
        ts = parse_iso_ts(c.get("createdAt"))
        if ts >= latest_ts:
            latest_ts = ts
            latest_body = body
    return latest_ts, latest_body


def list_failed_main_runs(repo_root: Path) -> list[dict[str, Any]]:
    res = run_gh(
        [
            "run", "list",
            "--branch", "main",
            "--status", "failure",
            "--limit", "5",
            "--json", "databaseId,workflowName,headSha,url,createdAt",
        ],
        cwd=repo_root,
        check=False,
    )
    if res.returncode != 0 or not res.stdout.strip():
        return []
    return json.loads(res.stdout)


def fetch_failed_run_tail(repo_root: Path, run_id: int, max_chars: int = 4000) -> tuple[str, str]:
    res = run_gh(["run", "view", str(run_id), "--log-failed"], cwd=repo_root, check=False)
    raw = (res.stdout or res.stderr or "").strip()
    lines = [ln for ln in raw.splitlines() if ln.strip()]
    # 提取稳定指纹：去除时间戳与动态内存地址
    sig_lines = []
    for ln in lines[:15]:
        cleaned = re.sub(r"\d{4}-\d{2}-\d{2}T[\d:.]+Z", "", ln)
        cleaned = re.sub(r"0x[0-9a-fA-F]+", "0xADDR", cleaned)
        sig_lines.append(cleaned.strip())
    sig_source = "\n".join(sig_lines) or f"run-{run_id}"
    fp = hashlib.sha256(sig_source.encode("utf-8")).hexdigest()[:12]
    tail = "\n".join(lines[-80:])[-max_chars:]
    return fp, tail


def count_open_ci_issues(repo_root: Path) -> int:
    res = run_gh(
        ["issue", "list", "--state", "open", "--label", "ci-broken", "--json", "number"],
        cwd=repo_root,
        check=False,
    )
    if res.returncode != 0 or not res.stdout.strip():
        return 0
    return len(json.loads(res.stdout))


PR_STATUS_QUERY = """
query($owner: String!, $name: String!, $prNumber: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $prNumber) {
      state
      isDraft
      headRefOid
      url
      commits(last: 1) {
        nodes {
          commit {
            oid
            pushedDate
            committedDate
            statusCheckRollup {
              state
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    status
                    conclusion
                    detailsUrl
                  }
                  ... on StatusContext {
                    context
                    state
                    targetUrl
                  }
                }
              }
            }
          }
        }
      }
      reviews(last: 20) {
        nodes {
          author { login }
          state
          body
          submittedAt
          commit { oid }
        }
      }
      reviewThreads(first: 50) {
        nodes {
          isResolved
          isOutdated
          comments(first: 10) {
            nodes {
              author { login }
              body
              path
              line
            }
          }
        }
      }
    }
  }
}
"""


def get_repo_owner_name(repo_root: Path) -> tuple[str, str]:
    res = run_gh(["repo", "view", "--json", "owner,name"], cwd=repo_root)
    data = json.loads(res.stdout)
    return data["owner"]["login"], data["name"]


def inspect_pr_status(repo_root: Path, pr_number: int) -> dict[str, Any]:
    """聚合 PR 的合并状态、最新 SHA 的 CI 检查结论以及 CodeRabbit 评审意见"""
    owner, name = get_repo_owner_name(repo_root)
    res = run_gh(
        [
            "api", "graphql",
            "-f", f"query={PR_STATUS_QUERY}",
            "-F", f"owner={owner}",
            "-F", f"name={name}",
            "-F", f"prNumber={pr_number}",
        ],
        cwd=repo_root,
    )
    pr = json.loads(res.stdout)["data"]["repository"]["pullRequest"]
    head_sha = pr["headRefOid"]
    commit_nodes = pr["commits"]["nodes"]
    commit_node = commit_nodes[0]["commit"] if commit_nodes else {}
    pushed_ts = parse_iso_ts(commit_node.get("pushedDate") or commit_node.get("committedDate"))

    rollup = commit_node.get("statusCheckRollup")
    checks_pending = False
    failed_checks: list[dict[str, str]] = []

    if rollup is None:
        # 刚推送尚未注册 Workflow 时视为 Pending（60 秒保护窗）
        now_ts = int(datetime.now(timezone.utc).timestamp())
        if now_ts - pushed_ts < 60:
            checks_pending = True
    else:
        for ctx in rollup.get("contexts", {}).get("nodes", []):
            typename = ctx.get("__typename")
            if typename == "CheckRun":
                if ctx.get("status") != "COMPLETED":
                    checks_pending = True
                elif ctx.get("conclusion") in (
                    "FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"
                ):
                    failed_checks.append(
                        {"name": ctx.get("name", "check"), "url": ctx.get("detailsUrl", "")}
                    )
            elif typename == "StatusContext":
                st = ctx.get("state")
                if st in ("EXPECTED", "PENDING"):
                    checks_pending = True
                elif st in ("FAILURE", "ERROR"):
                    failed_checks.append(
                        {"name": ctx.get("context", "status"), "url": ctx.get("targetUrl", "")}
                    )

    # 检查 CodeRabbit 是否已对当前 head_sha 发表过 Review，并收集未解决的评审线程
    coderabbit_reviewed_head = False
    review_summaries: list[str] = []
    for rv in pr.get("reviews", {}).get("nodes", []):
        author = (rv.get("author") or {}).get("login", "").lower()
        rv_oid = (rv.get("commit") or {}).get("oid")
        if "coderabbit" in author and rv_oid == head_sha:
            coderabbit_reviewed_head = True
        if rv_oid == head_sha and rv.get("state") == "CHANGES_REQUESTED":
            review_summaries.append(f"[{author} CHANGES_REQUESTED]:\n{rv.get('body', '').strip()}")

    unresolved_threads: list[str] = []
    for th in pr.get("reviewThreads", {}).get("nodes", []):
        if th.get("isResolved") or th.get("isOutdated"):
            continue
        comments = th.get("comments", {}).get("nodes", [])
        if not comments:
            continue
        first = comments[0]
        author = (first.get("author") or {}).get("login", "")
        path = first.get("path", "unknown")
        line = first.get("line") or "?"
        snippet = "\n---\n".join(
            f"@{ (c.get('author') or {}).get('login', 'reviewer') }: {c.get('body', '').strip()}"
            for c in comments
        )
        unresolved_threads.append(f"File `{path}:{line}` (opened by @{author}):\n{snippet}")

    return {
        "state": pr["state"],                 # OPEN | CLOSED | MERGED
        "is_draft": pr["isDraft"],
        "url": pr["url"],
        "head_sha": head_sha,
        "pushed_ts": pushed_ts,
        "checks_pending": checks_pending,
        "failed_checks": failed_checks,
        "coderabbit_reviewed_head": coderabbit_reviewed_head,
        "actionable_feedback": review_summaries + unresolved_threads,
    }


def fetch_failed_check_logs(repo_root: Path, failed_checks: list[dict[str, str]]) -> str:
    """从 detailsUrl 中提取 GitHub Actions run_id 并拉取失败日志尾部"""
    chunks: list[str] = []
    seen_runs: set[str] = set()
    for chk in failed_checks:
        url = chk.get("url", "")
        m = re.search(r"/actions/runs/(\d+)", url)
        if m and m.group(1) not in seen_runs:
            run_id = m.group(1)
            seen_runs.add(run_id)
            _, tail = fetch_failed_run_tail(repo_root, int(run_id), max_chars=3500)
            chunks.append(f"### Failed Check `{chk['name']}` (Run {run_id})\n```\n{tail}\n```")
        else:
            chunks.append(f"### Failed Check `{chk['name']}`\nURL: {url}")
    return "\n\n".join(chunks)

```

---

## 6. Claude Code 异步沙箱执行器：`tools/agent_flow/worker.py`

支持三种启动动作：

1. `--action fix`：首次认领或超时接管修复根因并提 Draft PR；
2. `--action resume_pr`：CI 红灯或 CodeRabbit 意见聚合后原会话 `--resume` 修复并更新 PR；
3. `--action resume_decision`：人工拍板移除 `status:needs-decision`（可带 `allow:*` 标签与评论指示）后唤醒原挂起会话继续推进。

```python
from __future__ import annotations
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

from .config import Config
from .db import TaskStore
from .gh_client import (
    extract_allow_flags,
    get_issue_detail,
    latest_non_bot_comment_ts,
    post_fsm_comment,
    run_gh,
    set_issue_status_label,
)

ALLOWED_TOOLS = (
    "Read,Edit,Write,Glob,Grep,"
    "Bash(go test *),Bash(make *),Bash(pytest *),Bash(npm test*),"
    "Bash(git status*),Bash(git diff*),Bash(git log*),Bash(git show*),"
    "Bash(gh issue create *)"
)


def run_cmd(cmd: list[str], cwd: Path, env: dict[str, str] | None = None, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=cwd,
        env=env,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=check,
    )


def invoke_claude(cfg: Config, worktree: Path, prompt: str, resume_session: str | None) -> tuple[str | None, str]:
    """调用无头 Claude Code；不开启新 session 以便与 worker.py 共享 PGID"""
    cmd = [
        "claude",
        "-p", prompt,
        "--output-format", "json",
        "--max-turns", str(cfg.claude_max_turns),
        "--allowedTools", ALLOWED_TOOLS,
    ]
    if cfg.claude_model:
        cmd.extend(["--model", cfg.claude_model])
    if resume_session:
        cmd.extend(["--resume", resume_session])

    res = subprocess.run(
        cmd,
        cwd=worktree,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        timeout=cfg.claude_timeout_sec,
        check=False,
    )

    # 若 --resume 因本地会话文件被清理失败，自动降级读取 .agent-handoff.md 冷启动
    if res.returncode != 0 and resume_session:
        handoff_file = worktree / ".agent-handoff.md"
        handoff_ctx = handoff_file.read_text(encoding="utf-8") if handoff_file.exists() else ""
        fallback_prompt = f"【前序会话恢复摘要】\n{handoff_ctx}\n\n【当前任务】\n{prompt}"
        return invoke_claude(cfg, worktree, fallback_prompt, resume_session=None)

    if res.returncode != 0:
        raise RuntimeError(f"claude 退出码 {res.returncode}: {res.stderr.strip() or res.stdout.strip()}")

    payload = json.loads(res.stdout)
    return payload.get("session_id"), payload.get("result", "").strip()


def commit_working_tree_if_dirty(wt_path: Path, message: str) -> None:
    st = run_cmd(["git", "status", "--porcelain"], cwd=wt_path)
    lines = [
        ln for ln in st.stdout.splitlines()
        if not ln.strip().endswith((".agent-handoff.md", ".agent-feedback.md"))
    ]
    if lines:
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(
            ["git", "reset", "HEAD", "--", ".agent-handoff.md", ".agent-feedback.md"],
            cwd=wt_path,
            check=False,
        )
        run_cmd(["git", "commit", "-m", message], cwd=wt_path, check=False)


def write_handoff(wt_path: Path, issue_num: int, summary: str) -> None:
    diff_stat = run_cmd(["git", "diff", "--stat", "origin/main...HEAD"], cwd=wt_path, check=False).stdout
    content = f"# Issue #{issue_num} Handoff Context\n\n## Summary\n{summary}\n\n## Diff Stat\n```\n{diff_stat}\n```\n"
    (wt_path / ".agent-handoff.md").write_text(content, encoding="utf-8")


def cleanup_worktree(repo_root: Path, wt_path: Path) -> None:
    if wt_path.exists():
        run_cmd(["git", "worktree", "remove", "--force", str(wt_path)], cwd=repo_root, check=False)
    run_cmd(["git", "worktree", "prune"], cwd=repo_root, check=False)


def run_gate_with_retries(
    cfg: Config,
    store: TaskStore,
    issue_num: int,
    epoch: int,
    wt_path: Path,
    allow_flags: list[str],
    session_id: str | None,
) -> tuple[int, str, str | None, str]:
    """执行 check-escalation.sh；若是测试报错而非越权（code != 42），允许本地自动 --resume 重试"""
    gate_script = cfg.repo_root / "scripts" / "check-escalation.sh"
    env = {
        **os.environ,
        "ALLOW_FLAGS": ",".join(allow_flags),
        "AGENT_TEST_CMD": cfg.test_cmd,
        "AGENT_DOCS_CMD": cfg.docs_cmd,
    }

    last_summary = ""
    for attempt in range(cfg.max_local_gate_retries + 1):
        gate = run_cmd([str(gate_script)], cwd=wt_path, env=env, check=False)
        output = f"{gate.stdout}\n{gate.stderr}".strip()
        if gate.returncode == 0:
            return 0, output, session_id, last_summary
        if gate.returncode == 42:
            return 42, output, session_id, last_summary

        if attempt >= cfg.max_local_gate_retries:
            return gate.returncode, output, session_id, last_summary

        repair_prompt = (
            f"本地门禁检查未通过（第 {attempt + 1} 次失败，退出码 {gate.returncode}）：\n"
            f"```\n{output[-4000:]}\n```\n"
            "请直接修复上述报错；若确认必须越界修改，首行输出 `NEEDS_DECISION: <原因>`。"
        )
        session_id, last_summary = invoke_claude(cfg, wt_path, repair_prompt, resume_session=session_id)
        if session_id and store.verify_epoch(issue_num, epoch):
            store.update_fields(issue_num, session_id=session_id)
        if last_summary.startswith(("NEEDS_DECISION:", "RELEASED:")):
            return 42 if last_summary.startswith("NEEDS_DECISION:") else 99, last_summary, session_id, last_summary
        commit_working_tree_if_dirty(wt_path, f"fix: address local gate check for #{issue_num}")

    return 1, "Gate retries exhausted", session_id, last_summary


def transition_needs_decision(
    cfg: Config, store: TaskStore, issue_num: int, epoch: int, wt_path: Path, branch: str, reason: str
) -> None:
    if not store.verify_epoch(issue_num, epoch):
        return
    # 推送 WIP 分支保留现场，挂起 Worktree 等待人工拍板
    run_cmd(["git", "push", "-u", "origin", branch, "--force-with-lease"], cwd=wt_path, check=False)
    now = int(__import__("time").time())
    store.update_fields(issue_num, status="NEEDS_DECISION", worker_pgid=None, needs_decision_at=now)
    set_issue_status_label(cfg.repo_root, issue_num, "status:needs-decision")
    post_fsm_comment(
        cfg.repo_root,
        issue_num,
        f"⚠️ **触发升级门禁，转人工拍板（`NeedsDecision`）**\n\n```\n{reason[-3000:]}\n```\n\n"
        "👉 **人工处理方式**：\n"
        "1. 在评论区回复拍板结论，按需打上豁免标签（`allow:large-diff` / `allow:docs` / `allow:nix`）；\n"
        "2. 移除 `status:needs-decision` 标签，L0 将自动唤醒原会话继续执行。",
        {"event": "needs_decision", "epoch": epoch},
    )


def transition_released(
    cfg: Config, store: TaskStore, issue_num: int, epoch: int, wt_path: Path, reason: str
) -> None:
    if not store.verify_epoch(issue_num, epoch):
        return
    cleanup_worktree(cfg.repo_root, wt_path)
    store.update_fields(issue_num, status="RELEASED", worker_pgid=None)
    set_issue_status_label(cfg.repo_root, issue_num, "status:claim-ready")
    post_fsm_comment(
        cfg.repo_root,
        issue_num,
        f"🔄 **当前会话主动释放租约（`Released`），已退回待认领池**\n\n原因：{reason[-1500:]}",
        {"event": "released", "epoch": epoch},
    )


def execute_worker(action: str, issue_num: int, epoch: int) -> None:
    cfg = Config()
    cfg.ensure_dirs()
    store = TaskStore(cfg.db_path)

    task = store.get_task(issue_num)
    if not task or not store.verify_epoch(issue_num, epoch):
        return

    wt_path = Path(task["worktree_path"])
    branch = task["branch_name"]
    session_id: str | None = task["session_id"]

    issue_detail = get_issue_detail(cfg.repo_root, issue_num)
    labels = [lb["name"] for lb in issue_detail.get("labels", [])]
    allow_flags = extract_allow_flags(labels)
    store.update_fields(issue_num, allow_flags=json.dumps(allow_flags))

    try:
        if action == "fix":
            prompt = (
                f"请排查并修复 GitHub Issue #{issue_num}：{issue_detail.get('title', '')}\n\n"
                f"### Issue 详情\n{issue_detail.get('body') or '(无正文)'}\n\n"
                f"### 当前已获人工豁免项\n{allow_flags or '无'}\n\n"
                "完成后请简要说明根因与验证结果。"
            )
            session_id, summary = invoke_claude(cfg, wt_path, prompt, resume_session=None)

        elif action == "resume_decision":
            _, human_reply = latest_non_bot_comment_ts(issue_detail)
            prompt = (
                f"人工已完成拍板并移除了 `status:needs-decision`。\n"
                f"最新人工指示：\n{human_reply or '(无额外文字评论，按最新豁免标签放行)'}\n"
                f"最新豁免标签：{allow_flags}\n"
                "请基于现有代码继续完成修复并确保测试通过。"
            )
            session_id, summary = invoke_claude(cfg, wt_path, prompt, resume_session=session_id)

        elif action == "resume_pr":
            feedback_path = wt_path / ".agent-feedback.md"
            feedback_text = feedback_path.read_text(encoding="utf-8") if feedback_path.exists() else ""
            prompt = (
                f"Draft PR #{task['pr_number']} 收到了新的 GitHub CI 失败日志或 CodeRabbit 评审意见。\n"
                "请阅读下方汇总（亦保存在 `.agent-feedback.md`），修复所有实质性缺陷与红灯用例：\n\n"
                f"{feedback_text[:12000]}"
            )
            session_id, summary = invoke_claude(cfg, wt_path, prompt, resume_session=session_id)
        else:
            raise ValueError(f"未知 worker action: {action}")

        if not store.verify_epoch(issue_num, epoch):
            return
        if session_id:
            store.update_fields(issue_num, session_id=session_id)

        # 检查显式放弃或升级协议头
        first_line = summary.splitlines()[0].strip() if summary else ""
        if first_line.startswith("RELEASED:"):
            transition_released(cfg, store, issue_num, epoch, wt_path, summary)
            return
        if first_line.startswith("NEEDS_DECISION:"):
            commit_working_tree_if_dirty(wt_path, f"wip: checkpoint before decision for #{issue_num}")
            write_handoff(wt_path, issue_num, summary)
            transition_needs_decision(cfg, store, issue_num, epoch, wt_path, branch, summary)
            return

        commit_msg = (
            f"fix: resolve #{issue_num}" if action != "resume_pr"
            else f"fix: address CI and review feedback for #{issue_num} (round {task['fix_rounds']})"
        )
        commit_working_tree_if_dirty(wt_path, commit_msg)

        gate_code, gate_out, session_id, retry_summary = run_gate_with_retries(
            cfg, store, issue_num, epoch, wt_path, allow_flags, session_id
        )
        final_summary = retry_summary or summary
        write_handoff(wt_path, issue_num, final_summary)

        if gate_code == 42:
            transition_needs_decision(cfg, store, issue_num, epoch, wt_path, branch, gate_out)
            return
        if gate_code != 0:
            transition_released(cfg, store, issue_num, epoch, wt_path, f"本地门禁多次修复未通过:\n{gate_out}")
            return

        # Push 前最终校验 Epoch Fencing，防止超时后发生双写覆盖
        if not store.verify_epoch(issue_num, epoch):
            return

        run_cmd(["git", "push", "-u", "origin", branch, "--force-with-lease"], cwd=wt_path)
        head_sha = run_cmd(["git", "rev-parse", "HEAD"], cwd=wt_path).stdout.strip()

        pr_number = task["pr_number"]
        if not pr_number:
            # 检查是否已有同分支 Open PR（例如从 NeedsDecision WIP 分支恢复）
            existing_pr = run_gh(
                ["pr", "list", "--head", branch, "--state", "open", "--json", "number"],
                cwd=wt_path,
                check=False,
            )
            pr_items = json.loads(existing_pr.stdout or "[]") if existing_pr.returncode == 0 else []
            if pr_items:
                pr_number = pr_items[0]["number"]
            else:
                pr_body = f"Closes #{issue_num}\n\n## Root Cause & Fix Summary\n{final_summary}\n"
                run_gh(
                    [
                        "pr", "create",
                        "--draft",
                        "--head", branch,
                        "--title", f"fix: {issue_detail.get('title', f'resolve #{issue_num}')} (#{issue_num})",
                        "--body", pr_body,
                    ],
                    cwd=wt_path,
                )
                view_pr = run_gh(["pr", "view", branch, "--json", "number"], cwd=wt_path)
                pr_number = json.loads(view_pr.stdout)["number"]

        # 注意：此处不把 last_handled_sha 设为新推送的 head_sha，留给 daemon 在新 SHA 的 CI 跑完后做聚合判定
        store.update_fields(
            issue_num,
            status="PR_OPENED",
            worker_pgid=None,
            pr_number=pr_number,
        )
        set_issue_status_label(cfg.repo_root, issue_num, "status:pr-opened")
        post_fsm_comment(
            cfg.repo_root,
            issue_num,
            f"🚀 **已推送提交至 Draft PR #{pr_number}**（Commit `{head_sha[:8]}`），等待 GitHub CI 与 CodeRabbit 检查。",
            {"event": "pr_pushed", "epoch": epoch, "pr": pr_number, "sha": head_sha},
        )

    except Exception as exc:
        if store.verify_epoch(issue_num, epoch):
            transition_released(cfg, store, issue_num, epoch, wt_path, f"Worker 执行异常: {exc}")
        raise


def main() -> None:
    parser = argparse.ArgumentParser(description="Agent Flow Headless Worker")
    parser.add_argument("--action", required=True, choices=["fix", "resume_pr", "resume_decision"])
    parser.add_argument("--issue", required=True, type=int)
    parser.add_argument("--epoch", required=True, type=int)
    args = parser.parse_args()
    execute_worker(args.action, args.issue, args.epoch)


if __name__ == "__main__":
    main()

```

---

## 7. L0 守护调度主循环：`tools/agent_flow/daemon.py`

L0 自身完全确定性、**0 Token 消耗**，每 60 秒非阻塞巡检五大任务闭环：

1. `scan_main_ci_failures`：`main` 红灯指纹去重与全局熔断建单；
2. `scan_active_leases`：90min 软租约活跃续期、超时转 `Warned`、30min 宽限期恢复或强杀旧 PGID 递增 `epoch` 接管；
3. `scan_needs_decision`：监听人工移除 `status:needs-decision`，热唤醒原挂起 Worktree 会话；
4. `scan_open_prs`：`PROpened` CI + CodeRabbit 防抖聚合唤醒、3 轮熔断及 PR/Issue 关闭后的 Worktree 垃圾回收；
5. `scan_claimable_issues`：按并发度上限认领 `status:claim-ready` 任务。

```python
from __future__ import annotations
import argparse
import json
import logging
import subprocess
import sys
import time
from pathlib import Path

from .config import Config
from .db import TaskStore, is_pgid_alive, kill_worker_pgid
from .gh_client import (
    count_open_ci_issues,
    ensure_labels,
    extract_allow_flags,
    fetch_failed_check_logs,
    fetch_failed_run_tail,
    get_issue_detail,
    inspect_pr_status,
    latest_non_bot_comment_ts,
    list_claim_ready_issues,
    list_failed_main_runs,
    post_fsm_comment,
    run_gh,
    set_issue_status_label,
)
from .worker import cleanup_worktree, run_cmd

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
log = logging.getLogger("agent_flow.l0")


def prepare_fresh_worktree(cfg: Config, issue_num: int, wt_path: Path, branch: str) -> None:
    """清理同一 Issue 历史残留 Worktree（避免同分支多 Worktree 冲突），从最新 origin/main 切出"""
    for old_wt in cfg.worktree_root.glob(f"issue-{issue_num}-e*"):
        cleanup_worktree(cfg.repo_root, old_wt)
    run_cmd(["git", "fetch", "origin", "main"], cwd=cfg.repo_root)
    run_cmd(
        ["git", "worktree", "add", "-B", branch, str(wt_path), "origin/main"],
        cwd=cfg.repo_root,
    )


def spawn_worker(cfg: Config, store: TaskStore, issue_num: int, epoch: int, action: str) -> None:
    log_path = cfg.logs_dir / f"issue-{issue_num}-e{epoch}-{action}.log"
    log_fh = open(log_path, "a", encoding="utf-8")
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m", "tools.agent_flow.worker",
            "--action", action,
            "--issue", str(issue_num),
            "--epoch", str(epoch),
        ],
        cwd=cfg.repo_root,
        stdout=log_fh,
        stderr=subprocess.STDOUT,
        start_new_session=True,  # proc.pid 即独立进程组 PGID
    )
    store.update_fields(issue_num, worker_pgid=proc.pid)
    log.info("Spawned worker action=%s issue=#%d epoch=%d pgid=%d", action, issue_num, epoch, proc.pid)


def get_worktree_last_activity_ts(wt_path: Path) -> int:
    if not wt_path.exists():
        return 0
    res = run_cmd(["git", "log", "-1", "--format=%ct"], cwd=wt_path, check=False)
    commit_ts = int(res.stdout.strip()) if res.returncode == 0 and res.stdout.strip().isdigit() else 0
    return commit_ts


# ---------------------------------------------------------------------------
# 1. main CI 红灯自动建单（指纹去重 + 全局熔断）
# ---------------------------------------------------------------------------
def scan_main_ci_failures(cfg: Config, store: TaskStore, dry_run: bool = False) -> None:
    runs = list_failed_main_runs(cfg.repo_root)
    for r in runs:
        run_id = int(r["databaseId"])
        wf_name = r.get("workflowName", "CI")
        fp, log_tail = fetch_failed_run_tail(cfg.repo_root, run_id)
        full_fp = f"{wf_name}:{fp}"

        row = store.conn.execute(
            "SELECT issue_number, last_run_id FROM ci_incidents WHERE fingerprint = ?",
            (full_fp,),
        ).fetchone()

        if row:
            issue_num = row["issue_number"]
            if row["last_run_id"] != run_id and not dry_run:
                detail = get_issue_detail(cfg.repo_root, issue_num)
                if detail.get("state") == "OPEN":
                    run_gh(
                        ["issue", "comment", str(issue_num), "--body", f"🔁 同指纹 `main` CI 再次失败：{r['url']}"],
                        cwd=cfg.repo_root,
                        check=False,
                    )
                    store.conn.execute(
                        "UPDATE ci_incidents SET last_run_id = ? WHERE fingerprint = ?",
                        (run_id, full_fp),
                    )
                    continue
            else:
                continue

        if count_open_ci_issues(cfg.repo_root) >= cfg.max_open_ci_issues:
            log.warning("Open ci-broken issues reached circuit breaker (%d), skip auto-create", cfg.max_open_ci_issues)
            return

        if dry_run:
            log.info("[DryRun] Would create CI failure issue for %s (run %d)", full_fp, run_id)
            continue

        init_status = "status:claim-ready" if cfg.auto_claim_ci_issues else "status:triage"
        title = f"[CI Broken] {wf_name} failed on main ({fp})"
        body = (
            f"检测到 `main` 分支 CI 失败（指纹 `ci-fp:{full_fp}`）\n"
            f"- Workflow: `{wf_name}`\n"
            f"- Commit: `{r.get('headSha', '')}`\n"
            f"- Run URL: {r.get('url', '')}\n\n"
            f"### 失败日志尾部\n```\n{log_tail}\n```"
        )
        out = run_gh(
            [
                "issue", "create",
                "--label", f"bug,ci-broken,{init_status}",
                "--title", title,
                "--body", body,
            ],
            cwd=cfg.repo_root,
        ).stdout.strip()
        created_num = int(out.rstrip("/").split("/")[-1])
        store.conn.execute(
            "INSERT OR REPLACE INTO ci_incidents (fingerprint, issue_number, last_run_id, created_at) VALUES (?, ?, ?, ?)",
            (full_fp, created_num, run_id, int(time.time())),
        )
        log.info("Created CI incident issue #%d for fingerprint %s", created_num, full_fp)


# ---------------------------------------------------------------------------
# 2. 租约巡检：Claimed -> Warned -> 宽限期恢复 或 强杀接管
# ---------------------------------------------------------------------------
def scan_active_leases(cfg: Config, store: TaskStore, dry_run: bool = False) -> None:
    now = int(time.time())
    tasks = store.list_by_statuses(("CLAIMED", "WARNED"))

    for t in tasks:
        issue_num = t["issue_number"]
        wt_path = Path(t["worktree_path"])
        detail = get_issue_detail(cfg.repo_root, issue_num)

        if detail.get("state") == "CLOSED":
            if not dry_run:
                kill_worker_pgid(t["worker_pgid"])
                cleanup_worktree(cfg.repo_root, wt_path)
                store.update_fields(issue_num, status="CLOSED", worker_pgid=None)
            continue

        commit_ts = get_worktree_last_activity_ts(wt_path)
        comment_ts, _ = latest_non_bot_comment_ts(detail)
        latest_activity = max(commit_ts, comment_ts)

        if t["status"] == "CLAIMED":
            # 若有新提交或评论活跃，顺延软租约
            if latest_activity > t["claimed_at"] and latest_activity + cfg.lease_duration_sec > t["lease_until"]:
                if not dry_run:
                    store.update_fields(issue_num, lease_until=latest_activity + cfg.lease_duration_sec)
                continue

            if now > t["lease_until"]:
                log.warning("Issue #%d lease expired (90m), entering WARNED (30m grace)", issue_num)
                if not dry_run:
                    takeover_at = now + cfg.grace_duration_sec
                    store.update_fields(issue_num, status="WARNED", warned_at=now, takeover_at=takeover_at)
                    set_issue_status_label(cfg.repo_root, issue_num, "status:warned")
                    post_fsm_comment(
                        cfg.repo_root,
                        issue_num,
                        "⏰ **90 分钟软租约已到期且无新提交（`Warned`）**：进入 30 分钟宽限期，若仍无进展将强杀旧会话并由新会话接管。",
                        {"event": "warned", "epoch": t["epoch"], "takeover_at": takeover_at},
                    )

        elif t["status"] == "WARNED":
            warned_at = t["warned_at"] or t["lease_until"]
            # 宽限期内原持有者回复或产生新提交 -> 恢复为 Claimed
            if latest_activity > warned_at:
                log.info("Issue #%d detected activity during grace period, recovering to CLAIMED", issue_num)
                if not dry_run:
                    store.update_fields(
                        issue_num,
                        status="CLAIMED",
                        warned_at=None,
                        takeover_at=None,
                        lease_until=now + cfg.lease_duration_sec,
                    )
                    set_issue_status_label(cfg.repo_root, issue_num, "status:claimed")
                    post_fsm_comment(
                        cfg.repo_root,
                        issue_num,
                        "✅ **宽限期内检测到新活动，租约已恢复（`Claimed`）**。",
                        {"event": "lease_recovered", "epoch": t["epoch"]},
                    )
                continue

            # 超过 takeover_at (30min) 仍无进展 -> 强杀旧进程组，递增 epoch 新会话接管
            if t["takeover_at"] and now > t["takeover_at"]:
                new_epoch = t["epoch"] + 1
                log.warning("Issue #%d grace expired, killing pgid=%s and taking over with epoch=%d", issue_num, t["worker_pgid"], new_epoch)
                if dry_run:
                    continue

                kill_worker_pgid(t["worker_pgid"])
                new_wt = (cfg.worktree_root / f"issue-{issue_num}-e{new_epoch}").resolve()
                prepare_fresh_worktree(cfg, issue_num, new_wt, t["branch_name"])

                labels = [lb["name"] for lb in detail.get("labels", [])]
                store.update_fields(
                    issue_num,
                    status="CLAIMED",
                    epoch=new_epoch,
                    worker_pgid=None,
                    session_id=None,
                    worktree_path=str(new_wt),
                    allow_flags=json.dumps(extract_allow_flags(labels)),
                    claimed_at=now,
                    warned_at=None,
                    takeover_at=None,
                    lease_until=now + cfg.lease_duration_sec,
                )
                set_issue_status_label(cfg.repo_root, issue_num, "status:claimed", labels)
                post_fsm_comment(
                    cfg.repo_root,
                    issue_num,
                    f"⚡ **宽限期超时未响应，已终止旧会话并启动新会话接管（`epoch={new_epoch}`）**。",
                    {"event": "takeover", "epoch": new_epoch},
                )
                spawn_worker(cfg, store, issue_num, new_epoch, action="fix")


# ---------------------------------------------------------------------------
# 3. NeedsDecision 巡检：人工拍板移除标签后热恢复会话
# ---------------------------------------------------------------------------
def scan_needs_decision(cfg: Config, store: TaskStore, dry_run: bool = False) -> None:
    now = int(time.time())
    for t in store.list_by_statuses(("NEEDS_DECISION",)):
        issue_num = t["issue_number"]
        wt_path = Path(t["worktree_path"])
        detail = get_issue_detail(cfg.repo_root, issue_num)
        labels = [lb["name"] for lb in detail.get("labels", [])]

        if detail.get("state") == "CLOSED":
            if not dry_run:
                cleanup_worktree(cfg.repo_root, wt_path)
                store.update_fields(issue_num, status="CLOSED", worker_pgid=None)
            continue

        if "status:needs-decision" in labels:
            continue

        # 人工已移除 status:needs-decision 标签
        if dry_run:
            log.info("[DryRun] Would resume decision-approved issue #%d", issue_num)
            continue

        if wt_path.exists():
            allow_flags = extract_allow_flags(labels)
            store.update_fields(
                issue_num,
                status="CLAIMED",
                allow_flags=json.dumps(allow_flags),
                needs_decision_at=None,
                claimed_at=now,
                lease_until=now + cfg.lease_duration_sec,
                fix_rounds=0,  # 人工拍板后重置 PR 修复熔断计数
            )
            set_issue_status_label(cfg.repo_root, issue_num, "status:claimed", labels)
            post_fsm_comment(
                cfg.repo_root,
                issue_num,
                f"▶️ **检测到人工拍板完成（豁免项：`{allow_flags or '无'}`），正在唤醒原挂起会话继续执行**。",
                {"event": "decision_resumed", "epoch": t["epoch"], "allow": allow_flags},
            )
            spawn_worker(cfg, store, issue_num, t["epoch"], action="resume_decision")
        else:
            # 若本地 Worktree 已被人工清理，则回退至待认领池
            store.update_fields(issue_num, status="RELEASED", worker_pgid=None)
            set_issue_status_label(cfg.repo_root, issue_num, "status:claim-ready", labels)


# ---------------------------------------------------------------------------
# 4. PROpened 巡检：CI + CodeRabbit 聚合防抖唤醒、3 轮熔断与 Closed 回收
# ---------------------------------------------------------------------------
def scan_open_prs(cfg: Config, store: TaskStore, dry_run: bool = False) -> None:
    now = int(time.time())
    for t in store.list_by_statuses(("PR_OPENED",)):
        issue_num = t["issue_number"]
        pr_num = t["pr_number"]
        wt_path = Path(t["worktree_path"])

        if is_pgid_alive(t["worker_pgid"]) or not pr_num:
            continue

        pr_info = inspect_pr_status(cfg.repo_root, pr_num)

        # PR 已合并或关闭 -> 回收 Worktree 并标记 Closed
        if pr_info["state"] in ("MERGED", "CLOSED"):
            log.info("PR #%d is %s, cleaning up worktree for issue #%d", pr_num, pr_info["state"], issue_num)
            if not dry_run:
                cleanup_worktree(cfg.repo_root, wt_path)
                store.update_fields(issue_num, status="CLOSED", worker_pgid=None)
                set_issue_status_label(cfg.repo_root, issue_num, None)
            continue

        head_sha = pr_info["head_sha"]
        if head_sha == t["last_handled_sha"]:
            continue

        # 防抖：等待所有 CI Check 结束，且 CodeRabbit 已评审当前 SHA（或已满防抖等待窗口）
        if pr_info["checks_pending"]:
            continue
        elapsed_since_push = now - pr_info["pushed_ts"]
        if not pr_info["coderabbit_reviewed_head"] and elapsed_since_push < cfg.pr_debounce_sec:
            continue

        failed_checks = pr_info["failed_checks"]
        feedback_items = pr_info["actionable_feedback"]

        # Case A: CI 全绿且无未解决评审意见 -> 通知人工 Review & Merge（绝不自动 Merge）
        if not failed_checks and not feedback_items:
            log.info("PR #%d (SHA %s) is all green! Ready for human review.", pr_num, head_sha[:8])
            if not dry_run:
                store.update_fields(issue_num, last_handled_sha=head_sha, green_notified_sha=head_sha)
                if cfg.mark_pr_ready_on_green and pr_info["is_draft"]:
                    run_gh(["pr", "ready", str(pr_num)], cwd=cfg.repo_root, check=False)
                if t["green_notified_sha"] != head_sha:
                    post_fsm_comment(
                        cfg.repo_root,
                        issue_num,
                        f"✅ **PR #{pr_num}（`{head_sha[:8]}`）CI 全绿且无待修复评审意见**，请人工 Review 并 Merge（系统严格禁止自动合入）。",
                        {"event": "ready_for_human_merge", "pr": pr_num, "sha": head_sha},
                    )
            continue

        # Case B: 存在红灯或评审意见 -> 检查熔断上限（默认最多自动唤醒 3 轮）
        next_round = t["fix_rounds"] + 1
        if next_round > cfg.max_pr_fix_rounds:
            log.warning("PR #%d exceeded max fix rounds (%d), escalating to NEEDS_DECISION", pr_num, cfg.max_pr_fix_rounds)
            if not dry_run:
                store.update_fields(
                    issue_num,
                    status="NEEDS_DECISION",
                    last_handled_sha=head_sha,
                    needs_decision_at=now,
                )
                set_issue_status_label(cfg.repo_root, issue_num, "status:needs-decision")
                post_fsm_comment(
                    cfg.repo_root,
                    issue_num,
                    f"🛑 **PR #{pr_num} 连续 {cfg.max_pr_fix_rounds} 轮自动修复仍未全绿，触发熔断转 `NeedsDecision`**，请人工介入指导。",
                    {"event": "pr_fix_circuit_break", "pr": pr_num, "rounds": t["fix_rounds"]},
                )
            continue

        if dry_run:
            log.info("[DryRun] Would wake session for PR #%d round %d", pr_num, next_round)
            continue

        # 聚合 CI 报错日志与 CodeRabbit 评审详情写入 Worktree，唤醒原会话复用 Cache 修复
        ci_log_md = fetch_failed_check_logs(cfg.repo_root, failed_checks) if failed_checks else "无 CI 失败项。"
        review_md = "\n\n".join(feedback_items) if feedback_items else "无未解决的评审意见。"
        aggregated_md = (
            f"# PR #{pr_num} Feedback (Commit `{head_sha}` - Fix Round {next_round})\n\n"
            f"## 1. GitHub CI 失败日志\n{ci_log_md}\n\n"
            f"## 2. CodeRabbit / Reviewer 未解决意见\n{review_md}\n"
        )
        (wt_path / ".agent-feedback.md").write_text(aggregated_md, encoding="utf-8")

        store.update_fields(
            issue_num,
            fix_rounds=next_round,
            last_handled_sha=head_sha,
            lease_until=now + cfg.lease_duration_sec,
        )
        spawn_worker(cfg, store, issue_num, t["epoch"], action="resume_pr")


# ---------------------------------------------------------------------------
# 5. Open 待办池扫描与原子认领
# ---------------------------------------------------------------------------
def scan_claimable_issues(cfg: Config, store: TaskStore, dry_run: bool = False) -> None:
    running = store.count_running_workers()
    available_slots = cfg.max_concurrent_workers - running
    if available_slots <= 0:
        return

    candidates = list_claim_ready_issues(cfg.repo_root)
    for item in candidates:
        if available_slots <= 0:
            break
        issue_num = int(item["number"])
        existing = store.get_task(issue_num)
        if existing and existing["status"] in ("CLAIMED", "WARNED", "PR_OPENED", "NEEDS_DECISION"):
            continue

        labels = [lb["name"] for lb in item.get("labels", [])]
        allow_flags = extract_allow_flags(labels)

        if dry_run:
            log.info("[DryRun] Would claim issue #%d (%s)", issue_num, item.get("title"))
            available_slots -= 1
            continue

        claimed = store.try_claim_issue(issue_num, cfg.worktree_root, allow_flags, cfg.lease_duration_sec)
        if not claimed:
            continue

        wt_path = Path(claimed["worktree_path"])
        prepare_fresh_worktree(cfg, issue_num, wt_path, claimed["branch_name"])
        set_issue_status_label(cfg.repo_root, issue_num, "status:claimed", labels)
        post_fsm_comment(
            cfg.repo_root,
            issue_num,
            f"🤖 **L0 已认领该任务（`epoch={claimed['epoch']}`）**，分配独立 Worktree 并启动 90 分钟软租约。",
            {
                "event": "claimed",
                "epoch": claimed["epoch"],
                "lease_until": claimed["lease_until"],
            },
        )
        spawn_worker(cfg, store, issue_num, claimed["epoch"], action="fix")
        available_slots -= 1


def run_tick(cfg: Config, store: TaskStore, dry_run: bool = False) -> None:
    scan_main_ci_failures(cfg, store, dry_run=dry_run)
    scan_active_leases(cfg, store, dry_run=dry_run)
    scan_needs_decision(cfg, store, dry_run=dry_run)
    scan_open_prs(cfg, store, dry_run=dry_run)
    scan_claimable_issues(cfg, store, dry_run=dry_run)


def main() -> None:
    parser = argparse.ArgumentParser(description="L0 Autonomous Issue-to-PR Orchestrator")
    parser.add_argument("--once", action="store_true", help="仅执行单次巡检后退出")
    parser.add_argument("--dry-run", action="store_true", help="只打印拟执行动作，不写库不改 GitHub")
    parser.add_argument("--init-labels", action="store_true", help="初始化仓库所需的 GitHub Labels")
    args = parser.parse_args()

    cfg = Config()
    cfg.ensure_dirs()
    store = TaskStore(cfg.db_path)

    if args.init_labels:
        ensure_labels(cfg.repo_root)
        log.info("GitHub labels initialized.")
        if args.once and not args.dry_run:
            return

    if args.once:
        run_tick(cfg, store, dry_run=args.dry_run)
        return

    log.info("L0 Daemon started (repo=%s, poll=%ds, max_workers=%d)", cfg.repo_root, cfg.poll_interval_sec, cfg.max_concurrent_workers)
    while True:
        try:
            run_tick(cfg, store, dry_run=args.dry_run)
        except Exception as exc:
            log.exception("Tick error (will retry next cycle): %s", exc)
        time.sleep(cfg.poll_interval_sec)


if __name__ == "__main__":
    main()

```

记得同时创建空的 `tools/agent_flow/__init__.py` 以确保 `python -m tools.agent_flow.daemon` 模块导入生效。

---

## 8. 交付自检与上线启动清单（AI 助手执行完代码后逐条校验）

请按顺序在终端运行以下命令完成闭环验证：

1. **前置工具链鉴权确认**：
```bash
gh auth status
claude --version

```


2. **Python 字节码与类型/语法静态校验**：
```bash
python3 -m py_compile tools/agent_flow/*.py
bash -n scripts/check-escalation.sh
chmod +x scripts/check-escalation.sh

```


3. **初始化仓库状态标签（首次执行一次）**：
```bash
python3 -m tools.agent_flow.daemon --init-labels --once

```


4. **无副作用空跑验收（Dry-Run Smoke Test）**：
```bash
# 根据实际仓库技术栈覆盖门禁测试命令（例如 Go / Python / Node）
export AGENT_TEST_CMD="go test -race ./..."
export AGENT_DOCS_CMD="make docscheck"
python3 -m tools.agent_flow.daemon --once --dry-run

```


5. **常驻守护运行（`systemd --user` 或 `tmux`）**：
建议写入 `~/.config/systemd/user/agent-flow.service`：
```ini
[Unit]
Description=L0 Claude Code Issue-to-PR Orchestrator
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/ABS/PATH/TO/YOUR/REPO
Environment="AGENT_MAX_WORKERS=2"
Environment="AGENT_TEST_CMD=go test -race ./..."
Environment="AGENT_DOCS_CMD=make docscheck"
ExecStart=/usr/bin/env python3 -m tools.agent_flow.daemon
Restart=always
RestartSec=10

[Install]
WantedBy=default.target

```


启用命令：
```bash
systemctl --user daemon-reload
systemctl --user enable --now agent-flow.service
journalctl --user -u agent-flow.service -f

```



```

---

## 本仓库落地适配（2026-12-09）

本仓库是 FastAPI（Python 3.11+）+ Vue 3 栈，没有 Go / Nix，因此对方案做如下等价替换，其余协议（标签、状态机、门禁退出码、升级协议）保持不变：

| 方案默认 | 本仓库落地 |
| --- | --- |
| `go test -race ./...` 作为测试门禁 | `bash scripts/agent-gate.sh`：注入 worktree 依赖（`backend/.venv` / `frontend/node_modules` 符号链接）后运行仓库自带 `scripts/fast-gate.sh`（black/ruff/mypy/vulture + 定向 pytest + 前端 lint/type-check/knip） |
| `make docscheck` 作为文档一致性门禁 | `bash scripts/agent-docs.sh`：FastAPI OpenAPI 必须可导出；仓库入库 `docs/api/openapi.json` 快照后自动做漂移比对 |
| `.nix` hash 完整性门禁 | 依赖声明门禁：修改 `backend/pyproject.toml` 或 `frontend/package*.json` 视为越权，需 `allow:deps` 豁免 |
| 依赖仅标准库 | 编排器只依赖 Python 3 标准库（`sqlite3`/`subprocess`/`urllib` 等），不新增 pip 依赖；质量门禁的依赖走仓库既有 venv |
| Claude Code 白名单含 `go test` / `make` | 白名单改为 `pytest` / `python -m pytest` / `npm run` / `bash scripts/fast-gate.sh` / 只读 git / `gh issue create` |

部署：`systemd --user` 单元见 `ops/systemd/agent-flow.service`，环境变量样例见 `ops/systemd/agent-flow.env.example`；
运行目录默认 `~/.agent-flow`（SQLite + 日志），worktree 默认 `<repo 父目录>/agent-worktrees`。
