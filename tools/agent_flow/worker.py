from __future__ import annotations
import argparse
import json
import os
import re
import subprocess
import sys
import time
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

# 无头 Claude Code 的工具白名单（本仓库 = FastAPI + Vue3）：
#   只读文件 + 局部编辑 + 仓库自带门禁/定向测试 + 只读 git 查询 + 另开 Issue 分流无关 Bug。
ALLOWED_TOOLS = (
    "Read",
    "Edit",
    "Write",
    "Glob",
    "Grep",
    "Bash(git status:*)",
    "Bash(git diff:*)",
    "Bash(git log:*)",
    "Bash(git show:*)",
    "Bash(pytest:*)",
    "Bash(python -m pytest:*)",
    "Bash(python3 -m pytest:*)",
    "Bash(python -m compileall:*)",
    "Bash(python3 -m compileall:*)",
    "Bash(bash scripts/fast-gate.sh:*)",
    "Bash(bash scripts/agent-gate.sh:*)",
    "Bash(npm run:*)",
    "Bash(npx vitest run:*)",
    "Bash(gh issue create:*)",
    "Bash(gh issue list:*)",
    "Bash(gh issue view:*)",
    "Bash(gh pr view:*)",
    "Bash(gh pr list:*)",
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


# 网关经共享代理（mihomo fake-ip）时，长会话偶发连接被重置：命中这些特征按整次调用重试
TRANSIENT_FAILURE_MARKERS = (
    "econnreset",
    "connection dropped",
    "connection error",
    "socket hang up",
    "etimedout",
    "econnrefused",
    "epipe",
    "ssl_error",
    "ssl error",
    "fetch failed",
    "api error: 5",
    "overloaded",
)


def _is_transient_failure(text: str) -> bool:
    blob = text.lower()
    return any(marker in blob for marker in TRANSIENT_FAILURE_MARKERS)


def build_headless_env(cfg: Config, slot: int) -> dict[str, str]:
    """构造 Worker、Claude 与本地门禁共享的槽位隔离环境。"""
    env = {
        **os.environ,
        "CI": "true",
        "GIT_TERMINAL_PROMPT": "0",
        "GH_PROMPT_DISABLED": "1",
        "AGENT_WORKER_SLOT": str(slot),
        "AGENT_PORT_OFFSET": str(getattr(cfg, "port_base", 21000) + slot * 100),
    }
    db_url_template = getattr(cfg, "db_url_template", "")
    if db_url_template:
        db_url = db_url_template.format(slot=slot)
        env["DATABASE_URL"] = db_url
        env["TEST_DATABASE_URL"] = db_url
    return env


def invoke_claude(
    cfg: Config,
    worktree: Path,
    prompt: str,
    resume_session: str | None,
    headless_env: dict[str, str] | None = None,
) -> tuple[str | None, str]:
    """调用无头 Claude Code；瞬时网络故障按整次调用重试，避免一次连接抖动就退回待认领池。"""
    env = headless_env if headless_env is not None else build_headless_env(cfg, 0)
    attempts = max(0, cfg.claude_invoke_retries) + 1
    for attempt in range(1, attempts + 1):
        try:
            return _invoke_claude_once(cfg, worktree, prompt, resume_session, headless_env=env)
        except RuntimeError as exc:
            if attempt >= attempts or not _is_transient_failure(str(exc)):
                raise
            delay = max(1, cfg.claude_retry_backoff_sec) * attempt
            print(
                f"[worker] claude 第 {attempt}/{attempts} 次调用遇瞬时故障，{delay}s 后重试: {exc}"[:600],
                file=sys.stderr,
                flush=True,
            )
            time.sleep(delay)
    raise RuntimeError("claude 重试耗尽")  # pragma: no cover


def _invoke_claude_once(
    cfg: Config,
    worktree: Path,
    prompt: str,
    resume_session: str | None,
    headless_env: dict[str, str] | None = None,
) -> tuple[str | None, str]:
    """调用无头 Claude Code；不开启新 session 以便与 worker.py 共享 PGID"""
    env = headless_env if headless_env is not None else build_headless_env(cfg, 0)
    cmd = [
        "claude",
        "-p", prompt,
        "--output-format", "json",
        "--max-turns", str(cfg.claude_max_turns),
        "--strict-mcp-config",
    ]
    if getattr(cfg, "claude_mcp_config", ""):
        cmd.extend(["--mcp-config", cfg.claude_mcp_config])
    for tool in ALLOWED_TOOLS:
        # --allowedTools 是变参：逐个传，避免逗号拼接被当成单个工具名
        cmd.extend(["--allowedTools", tool])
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
        env=env,
        timeout=cfg.claude_timeout_sec,
        check=False,
        stdin=subprocess.DEVNULL,
    )

    # 若 --resume 因本地会话文件被清理失败，自动降级读取 .agent-handoff.md 冷启动
    if res.returncode != 0 and resume_session:
        handoff_file = worktree / ".agent-handoff.md"
        handoff_ctx = handoff_file.read_text(encoding="utf-8") if handoff_file.exists() else ""
        fallback_prompt = f"【前序会话恢复摘要】\n{handoff_ctx}\n\n【当前任务】\n{prompt}"
        return _invoke_claude_once(cfg, worktree, fallback_prompt, resume_session=None, headless_env=env)

    if res.returncode != 0:
        # stderr 常只有 unrecognized_model 警告，真正的错误在 stdout 的 JSON 里，一并带出
        detail = "\n".join(part.strip() for part in (res.stderr, res.stdout) if part and part.strip())
        raise RuntimeError(f"claude 退出码 {res.returncode}: {detail[-4000:]}")

    payload = json.loads(res.stdout)
    return payload.get("session_id"), payload.get("result", "").strip()


def commit_working_tree_if_dirty(wt_path: Path, subject: str, body: str = "") -> None:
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
        cmd = ["git", "commit", "-m", subject]
        if body:
            cmd.extend(["-m", body])
        run_cmd(cmd, cwd=wt_path, check=False)


def clean_issue_title(raw_title: str, issue_num: int) -> str:
    title = (raw_title or "").strip()
    while True:
        updated = re.sub(r"^(?:\[[^\]]+\]\s*)+", "", title)
        updated = re.sub(
            r"^(?:fix|bug|feat|chore|refactor|docs|test|ci|build|perf|style)(?:\([^)]*\))?!?:\s*",
            "",
            updated,
            flags=re.IGNORECASE,
        ).strip()
        if updated == title:
            break
        title = updated
    title = re.sub(r"\s*\(#\d+\)\s*$", "", title).strip()
    return title or f"resolve issue #{issue_num}"


def branch_has_fix_commit(wt_path: Path, base_ref: str = "origin/main") -> bool:
    res = run_cmd(["git", "log", "--format=%s", f"{base_ref}..HEAD"], cwd=wt_path, check=False)
    if res.returncode != 0:
        return False
    return any(
        re.match(r"^fix(?:\([^)]*\))?!?:", ln.strip())
        for ln in res.stdout.splitlines()
    )


def completion_commit_message(
    wt_path: Path,
    action: str,
    issue_num: int,
    raw_title: str,
    fix_rounds: int,
) -> tuple[str, str]:
    """首个正式修复使用 fix:；后续自动修复全部保持 chore(agent):。"""
    if action == "resume_pr":
        return f"chore(agent): address CI and review feedback for #{issue_num} (round {fix_rounds})", ""
    if branch_has_fix_commit(wt_path):
        return f"chore(agent): apply decision updates for #{issue_num}", ""
    return f"fix: {clean_issue_title(raw_title, issue_num)}", f"Refs #{issue_num}"


def write_handoff(wt_path: Path, issue_num: int, summary: str) -> None:
    diff_stat = run_cmd(["git", "diff", "--stat", "origin/main...HEAD"], cwd=wt_path, check=False).stdout
    content = f"# Issue #{issue_num} Handoff Context\n\n## Summary\n{summary}\n\n## Diff Stat\n```\n{diff_stat}\n```\n"
    (wt_path / ".agent-handoff.md").write_text(content, encoding="utf-8")


def cleanup_worktree(repo_root: Path, wt_path: Path) -> None:
    if wt_path.exists():
        run_cmd(["git", "worktree", "remove", "--force", str(wt_path)], cwd=repo_root, check=False)
    run_cmd(["git", "worktree", "prune"], cwd=repo_root, check=False)


def get_remote_branch_sha(wt_path: Path, branch: str) -> str:
    """显式更新指定远端跟踪分支，避免 FETCH_HEAD 与 origin/<branch> 不一致。"""
    if not wt_path.is_dir():
        return ""
    refspec = f"+refs/heads/{branch}:refs/remotes/origin/{branch}"
    run_cmd(["git", "fetch", "origin", refspec], cwd=wt_path, check=False)
    res = run_cmd(
        ["git", "rev-parse", f"refs/remotes/origin/{branch}"],
        cwd=wt_path,
        check=False,
    )
    return res.stdout.strip() if res.returncode == 0 else ""


def sync_remote_human_commits(wt_path: Path, branch: str, issue_num: int) -> tuple[bool, str, str]:
    remote_sha = get_remote_branch_sha(wt_path, branch)
    if not remote_sha:
        return True, "", ""

    local_head = run_cmd(["git", "rev-parse", "HEAD"], cwd=wt_path).stdout.strip()
    if remote_sha == local_head:
        return True, remote_sha, ""

    is_ancestor = run_cmd(
        ["git", "merge-base", "--is-ancestor", remote_sha, local_head],
        cwd=wt_path,
        check=False,
    ).returncode == 0
    if is_ancestor:
        return True, remote_sha, ""

    commit_working_tree_if_dirty(
        wt_path,
        f"chore(agent): save checkpoint before remote sync for #{issue_num}",
    )
    rb = run_cmd(["git", "rebase", remote_sha], cwd=wt_path, check=False)
    if rb.returncode != 0:
        run_cmd(["git", "rebase", "--abort"], cwd=wt_path, check=False)
        err = (
            f"远端分支 `{branch}` 存在人工新提交（`{remote_sha[:8]}`），自动 Rebase 冲突：\n"
            f"{rb.stdout}\n{rb.stderr}"
        )
        return False, remote_sha, err

    log_res = run_cmd(
        ["git", "log", "--oneline", "--stat", f"{local_head}..{remote_sha}"],
        cwd=wt_path,
        check=False,
    )
    note = (
        "\n\n### ⚠️ 开发者近期从本地推送了以下人工提交（已同步至当前工作区）\n"
        f"请严格保留并尊重这些修改，仅在此基础上修复剩余问题：\n```\n{log_res.stdout[-2500:]}\n```\n"
    )
    return True, remote_sha, note


def safe_push_branch(
    wt_path: Path,
    branch: str,
    initial_remote_sha: str,
    allow_leased_overwrite: bool,
) -> tuple[bool, str]:
    """优先快进；只有新 epoch 才允许绑定明确旧 SHA 的受控覆盖。"""
    res = run_cmd(["git", "push", "-u", "origin", branch], cwd=wt_path, check=False)
    if res.returncode == 0:
        return True, ""

    if allow_leased_overwrite and initial_remote_sha:
        lease = f"--force-with-lease=refs/heads/{branch}:{initial_remote_sha}"
        res = run_cmd(["git", "push", "-u", "origin", branch, lease], cwd=wt_path, check=False)
        if res.returncode == 0:
            return True, ""

    remote_sha = get_remote_branch_sha(wt_path, branch)
    if not remote_sha:
        return False, f"Git Push 失败且无法读取远端分支 `{branch}`：\n{res.stdout}\n{res.stderr}"
    rb = run_cmd(["git", "rebase", remote_sha], cwd=wt_path, check=False)
    if rb.returncode != 0:
        run_cmd(["git", "rebase", "--abort"], cwd=wt_path, check=False)
        return False, f"推送时检测到远端并发提交且 Rebase 冲突：\n{rb.stdout}\n{rb.stderr}"

    retry = run_cmd(["git", "push", "-u", "origin", branch], cwd=wt_path, check=False)
    if retry.returncode == 0:
        return True, ""
    return False, f"Git Push 失败：\n{retry.stdout}\n{retry.stderr}"


def run_gate_with_retries(
    cfg: Config,
    store: TaskStore,
    issue_num: int,
    epoch: int,
    wt_path: Path,
    allow_flags: list[str],
    session_id: str | None,
    headless_env: dict[str, str] | None = None,
) -> tuple[int, str, str | None, str]:
    """执行 check-escalation.sh；若是测试报错而非越权（code != 42），允许本地自动 --resume 重试"""
    gate_script = cfg.repo_root / "scripts" / "check-escalation.sh"
    env = {
        **(headless_env if headless_env is not None else build_headless_env(cfg, 0)),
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
        session_id, last_summary = invoke_claude(
            cfg,
            wt_path,
            repair_prompt,
            resume_session=session_id,
            headless_env=env,
        )
        if session_id and store.verify_epoch(issue_num, epoch):
            store.update_fields(issue_num, session_id=session_id)
        if last_summary.startswith(("NEEDS_DECISION:", "RELEASED:")):
            return 42 if last_summary.startswith("NEEDS_DECISION:") else 99, last_summary, session_id, last_summary
        commit_working_tree_if_dirty(
            wt_path,
            f"chore(agent): fix local gate checks for #{issue_num} (attempt {attempt + 1})",
        )

    return 1, "Gate retries exhausted", session_id, last_summary


def transition_needs_decision(
    cfg: Config,
    store: TaskStore,
    issue_num: int,
    epoch: int,
    wt_path: Path,
    branch: str,
    reason: str,
    skip_push: bool = False,
) -> None:
    if not store.verify_epoch(issue_num, epoch):
        return
    # 普通快进推送 WIP 分支保留现场；远端冲突时绝不覆盖人工提交
    if not skip_push:
        run_cmd(["git", "push", "-u", "origin", branch], cwd=wt_path, check=False)
    now = int(__import__("time").time())
    store.update_fields(issue_num, status="NEEDS_DECISION", worker_pgid=None, needs_decision_at=now)
    set_issue_status_label(cfg.repo_root, issue_num, "status:needs-decision")
    post_fsm_comment(
        cfg.repo_root,
        issue_num,
        f"⚠️ **触发升级门禁，转人工拍板（`NeedsDecision`）**\n\n```\n{reason[-3000:]}\n```\n\n"
        "👉 **人工处理方式**：\n"
        "1. 在评论区回复拍板结论，按需打上豁免标签（`allow:large-diff` / `allow:docs` / `allow:deps`）；\n"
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


def transition_failed(
    cfg: Config, store: TaskStore, issue_num: int, epoch: int, wt_path: Path, reason: str
) -> None:
    """连续失败熔断：不再退回待认领池，避免 daemon 立即重新认领造成无限重试。"""
    if not store.verify_epoch(issue_num, epoch):
        return
    cleanup_worktree(cfg.repo_root, wt_path)
    store.update_fields(issue_num, status="FAILED", worker_pgid=None)
    set_issue_status_label(cfg.repo_root, issue_num, "status:failed")
    post_fsm_comment(
        cfg.repo_root,
        issue_num,
        f"❌ **连续失败达到上限，已熔断置 `status:failed`**（窗口 {cfg.failure_window_hours}h，上限 {cfg.max_failed_attempts} 次）\n\n"
        f"最后一次失败原因：\n```\n{reason[-1500:]}\n```\n\n"
        "👉 排查后重新打 `status:claim-ready` 即可再次唤醒。",
        {"event": "failed", "epoch": epoch},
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
    initial_remote_sha = get_remote_branch_sha(wt_path, branch)
    worker_slot = int(task.get("worker_slot") or 0)
    headless_env = build_headless_env(cfg, worker_slot)

    issue_detail = get_issue_detail(cfg.repo_root, issue_num)
    labels = [lb["name"] for lb in issue_detail.get("labels", [])]
    allow_flags = extract_allow_flags(labels)
    store.update_fields(issue_num, allow_flags=json.dumps(allow_flags))

    try:
        remote_note = ""
        if action in ("resume_pr", "resume_decision"):
            ok, _, remote_note = sync_remote_human_commits(wt_path, branch, issue_num)
            if not ok:
                write_handoff(wt_path, issue_num, remote_note)
                transition_needs_decision(
                    cfg,
                    store,
                    issue_num,
                    epoch,
                    wt_path,
                    branch,
                    remote_note,
                    skip_push=True,
                )
                return

        if action == "fix":
            prompt = (
                f"请排查并修复 GitHub Issue #{issue_num}：{issue_detail.get('title', '')}\n\n"
                f"### Issue 详情\n{issue_detail.get('body') or '(无正文)'}\n\n"
                f"### 当前已获人工豁免项\n{allow_flags or '无'}\n\n"
                "完成后请简要说明根因与验证结果。"
            )
            session_id, summary = invoke_claude(
                cfg, wt_path, prompt, resume_session=None, headless_env=headless_env
            )

        elif action == "resume_decision":
            _, human_reply = latest_non_bot_comment_ts(issue_detail)
            prompt = (
                f"人工已完成拍板并移除了 `status:needs-decision`。\n"
                f"最新人工指示：\n{human_reply or '(无额外文字评论，按最新豁免标签放行)'}\n"
                f"最新豁免标签：{allow_flags}\n"
                "请基于现有代码继续完成修复并确保测试通过。"
                f"{remote_note}"
            )
            session_id, summary = invoke_claude(
                cfg, wt_path, prompt, resume_session=session_id, headless_env=headless_env
            )

        elif action == "resume_pr":
            feedback_path = wt_path / ".agent-feedback.md"
            feedback_text = feedback_path.read_text(encoding="utf-8") if feedback_path.exists() else ""
            prompt = (
                f"Draft PR #{task['pr_number']} 收到了新的 GitHub CI 失败日志或 CodeRabbit 评审意见。\n"
                "请阅读下方汇总（亦保存在 `.agent-feedback.md`），修复所有实质性缺陷与红灯用例：\n\n"
                f"{feedback_text[:12000]}"
                f"{remote_note}"
            )
            session_id, summary = invoke_claude(
                cfg, wt_path, prompt, resume_session=session_id, headless_env=headless_env
            )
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
            commit_working_tree_if_dirty(
                wt_path,
                f"chore(agent): save checkpoint for #{issue_num}",
            )
            write_handoff(wt_path, issue_num, summary)
            transition_needs_decision(cfg, store, issue_num, epoch, wt_path, branch, summary)
            return

        commit_subject, commit_body = completion_commit_message(
            wt_path,
            action,
            issue_num,
            str(issue_detail.get("title") or ""),
            int(task["fix_rounds"]),
        )
        commit_working_tree_if_dirty(wt_path, commit_subject, commit_body)

        gate_code, gate_out, session_id, retry_summary = run_gate_with_retries(
            cfg,
            store,
            issue_num,
            epoch,
            wt_path,
            allow_flags,
            session_id,
            headless_env=headless_env,
        )
        final_summary = retry_summary or summary
        write_handoff(wt_path, issue_num, final_summary)

        if gate_code == 42:
            transition_needs_decision(cfg, store, issue_num, epoch, wt_path, branch, gate_out)
            return
        if gate_code != 0:
            store.record_worker_failure(issue_num, epoch)
            failures = store.count_recent_failures(issue_num, cfg.failure_window_hours)
            reason = f"本地门禁多次修复未通过:\n{gate_out}"
            if failures >= cfg.max_failed_attempts:
                transition_failed(cfg, store, issue_num, epoch, wt_path, reason)
            else:
                transition_released(cfg, store, issue_num, epoch, wt_path, reason)
            return

        # Push 前最终校验 Epoch Fencing，防止超时后发生双写覆盖
        if not store.verify_epoch(issue_num, epoch):
            return

        pushed, push_error = safe_push_branch(
            wt_path,
            branch,
            initial_remote_sha,
            allow_leased_overwrite=action == "fix",
        )
        if not pushed:
            write_handoff(wt_path, issue_num, push_error)
            transition_needs_decision(
                cfg,
                store,
                issue_num,
                epoch,
                wt_path,
                branch,
                push_error,
                skip_push=True,
            )
            return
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
                        "--title", f"fix: {clean_issue_title(str(issue_detail.get('title') or ''), issue_num)}",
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
            store.record_worker_failure(issue_num, epoch)
            failures = store.count_recent_failures(issue_num, cfg.failure_window_hours)
            reason = f"Worker 执行异常: {exc}"
            if failures >= cfg.max_failed_attempts:
                transition_failed(cfg, store, issue_num, epoch, wt_path, reason)
            else:
                transition_released(cfg, store, issue_num, epoch, wt_path, reason)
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
