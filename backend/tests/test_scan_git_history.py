"""全历史凭据扫描脚本的回归测试（Issue #166）。

关键点：这个脚本的价值在于「真的能红」。用一个带伪造私钥块的小仓库验证它
会以 critical 命中退出 1；再用一个干净仓库验证不会误报。
"""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "security" / "scan_git_history.py"

# 拼接避免本测试文件自身被扫描/误读成真实私钥
FAKE_KEY_HEADER = "-----BEGIN " + "OPENSSH PRIVATE KEY-----"


def _load_scanner():
    spec = importlib.util.spec_from_file_location("scan_git_history", SCRIPT_PATH)
    assert spec and spec.loader, "无法加载 scripts/security/scan_git_history.py"
    module = importlib.util.module_from_spec(spec)
    # 先注册再执行：dataclass 解析字符串注解需要 sys.modules 里能查到本模块
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _git(repo: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        text=True,
    )


def _init_repo(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    _git(path, "init", "-q")
    _git(path, "config", "user.email", "scan-test@example.com")
    _git(path, "config", "user.name", "scan-test")


def test_scan_detects_fake_private_key(tmp_path: Path) -> None:
    repo = tmp_path / "leaky-repo"
    _init_repo(repo)
    (repo / "deploy").mkdir()
    (repo / "deploy" / "key.txt").write_text(f"{FAKE_KEY_HEADER}\nAAAA\n", encoding="utf-8")
    _git(repo, "add", ".")
    _git(repo, "commit", "-q", "-m", "add key")

    scanner = _load_scanner()
    findings = scanner.scan_repository(repo)
    critical = [item for item in findings if item.severity == "critical"]

    assert critical, "扫描器没有识别出私钥块"
    assert any(item.category == "private-key-block" for item in critical)
    assert scanner.main(["--repo", str(repo), "--skip-internal"]) == 1


def test_scan_clean_repo_passes(tmp_path: Path) -> None:
    repo = tmp_path / "clean-repo"
    _init_repo(repo)
    (repo / "README.md").write_text("# clean\nno secrets here\n", encoding="utf-8")
    _git(repo, "add", ".")
    _git(repo, "commit", "-q", "-m", "init")

    scanner = _load_scanner()
    findings = scanner.scan_repository(repo, include_internal=False)

    assert [item for item in findings if item.severity == "critical"] == []
    assert scanner.main(["--repo", str(repo), "--skip-internal"]) == 0
