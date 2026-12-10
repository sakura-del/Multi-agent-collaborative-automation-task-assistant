#!/usr/bin/env python3
"""全 git 历史凭据扫描（Issue #166）。

公开仓库前必须回答一个问题：**历史上是否提交过真实凭据**？
这个脚本遍历所有分支/标签的 patch，按严重级别分类：

- ``critical``：私钥块、GitHub token、云厂商 access key、真实 provider key ——
  一旦出现，必须立即轮换并评估 rewrite 历史；脚本以非 0 退出。
- ``rotated``：已知泄露过、但已经轮换作废的演示口令（用来证明「扫描有效」，
  同时提醒不要把它们再贴回来）。
- ``internal``：内部主机地址/部署路径/账号标识 —— 不算密钥，但不应出现在公开
  文档；本仓库已把这些内容迁到私有运维档案，脚本把它们列为待人工确认项。

输出：控制台摘要 + 可选 JSON（``--json-out``）。退出码：critical > 0 → 1。

用法::

    python scripts/security/scan_git_history.py --repo .
    python scripts/security/scan_git_history.py --json-out /tmp/history-scan.json
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

# 真实凭据特征：命中即失败
CRITICAL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("private-key-block", re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----")),
    ("github-token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}")),
    ("aws-access-key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("provider-api-key", re.compile(r"\bsk-[A-Za-z0-9]{32,}\b")),
    ("slack-token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{20,}")),
)

# 已知泄露且已轮换的演示口令（拼接避免脚本自身/当前树命中）
ROTATED_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("rotated-demo-password", re.compile(re.escape("demo" + "12345"))),
    ("rotated-e2e-password", re.compile(re.escape("e2e-password-" + "2026"))),
)

# 内部标识：不藏着，但公开仓库不应再出现。
# 字面量用拼接，避免脚本自身被扫描时命中自己（history scan 会扫到本文件）。
INTERNAL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("prod-host-ip", re.compile(re.escape("47.253" + ".81.6"))),
    ("internal-deploy-dir", re.compile(re.escape("/opt/" + "veripaper"))),
    ("demo-password-file", re.compile(re.escape(".demo-" + "password"))),
    ("admin-account", re.compile(r"\b" + "Ling" + r"rove\b")),
    ("internal-test-host", re.compile(re.escape("10.0.10" + ".2"))),
)

COMMIT_MARKER = "@@SCAN_COMMIT@@"
MAX_EXAMPLES_PER_CATEGORY = 5


@dataclass(frozen=True)
class Finding:
    severity: str
    category: str
    commit: str
    path: str
    sample: str


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    ).stdout


def _classify(line: str) -> list[tuple[str, str, str]]:
    """返回 (severity, category, matched) 列表。"""
    hits: list[tuple[str, str, str]] = []
    for category, pattern in CRITICAL_PATTERNS:
        match = pattern.search(line)
        if match:
            hits.append(("critical", category, match.group(0)[:40]))
    for category, pattern in ROTATED_PATTERNS:
        match = pattern.search(line)
        if match:
            hits.append(("rotated", category, match.group(0)[:40]))
    for category, pattern in INTERNAL_PATTERNS:
        match = pattern.search(line)
        if match:
            hits.append(("internal", category, match.group(0)[:40]))
    return hits


def scan_repository(repo: Path, *, include_internal: bool = True) -> list[Finding]:
    """遍历全部提交的 patch，返回按类别归类的命中。"""
    findings: list[Finding] = []
    proc = subprocess.Popen(
        ["git", "-C", str(repo), "log", "--all", "--no-merges", "-p", f"--format={COMMIT_MARKER}%H"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    assert proc.stdout is not None
    commit = ""
    path = ""
    for line in proc.stdout:
        if line.startswith(COMMIT_MARKER):
            commit = line[len(COMMIT_MARKER) :].strip()
            path = ""
            continue
        if line.startswith("+++ b/"):
            path = line[6:].strip()
            continue
        if not line.startswith("+"):
            continue
        added = line[1:]
        for severity, category, matched in _classify(added):
            if severity == "internal" and not include_internal:
                continue
            findings.append(
                Finding(
                    severity=severity,
                    category=category,
                    commit=commit[:12],
                    path=path,
                    sample=matched,
                )
            )
    proc.wait()
    return findings


def summarize(findings: Iterable[Finding]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for finding in findings:
        counts[finding.severity] = counts.get(finding.severity, 0) + 1
    return counts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Scan full git history for leaked credentials.")
    parser.add_argument("--repo", type=Path, default=Path("."), help="repository root")
    parser.add_argument("--json-out", type=Path, default=None, help="write JSON report")
    parser.add_argument(
        "--skip-internal",
        action="store_true",
        help="omit internal host/path/account findings (critical checks still run)",
    )
    args = parser.parse_args(argv)

    if not (args.repo / ".git").exists():
        print(f"error: {args.repo} is not a git repository", file=sys.stderr)
        return 2

    findings = scan_repository(args.repo, include_internal=not args.skip_internal)
    counts = summarize(findings)

    print("== git history credential scan ==")
    print(f"repo: {args.repo.resolve()}")
    for severity in ("critical", "rotated", "internal"):
        items = [f for f in findings if f.severity == severity]
        print(f"{severity:<8} {len(items)} finding(s)")
        for item in items[:MAX_EXAMPLES_PER_CATEGORY]:
            print(f"  - [{item.category}] {item.commit} {item.path}: {item.sample}")
        if len(items) > MAX_EXAMPLES_PER_CATEGORY:
            print(f"  … {len(items) - MAX_EXAMPLES_PER_CATEGORY} more")

    if counts.get("critical", 0):
        print("\nFAIL: 历史中存在疑似真实凭据，请立即轮换并评估仓库历史处理。", file=sys.stderr)
    elif counts.get("rotated", 0):
        print("\nPASS（注意）：仅命中已轮换的历史演示口令；确认这些口令已作废。")
    else:
        print("\nPASS：未发现未轮换凭据。")

    if args.json_out:
        payload = {
            "repo": str(args.repo.resolve()),
            "counts": counts,
            "findings": [asdict(item) for item in findings],
        }
        args.json_out.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"report: {args.json_out}")

    return 1 if counts.get("critical", 0) else 0


if __name__ == "__main__":
    sys.exit(main())
