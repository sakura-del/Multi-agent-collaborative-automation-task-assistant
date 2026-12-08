<#
.SYNOPSIS
    本地快速确定性门禁（Windows 版，供开发者与 OpenCode 在提交前自检）。
#>
$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")

function Run-Step($Title, $WorkDir, $ScriptBlock) {
    Write-Host "==> $Title" -ForegroundColor Cyan
    Push-Location $WorkDir
    try {
        & $ScriptBlock
        if ($LASTEXITCODE -ne 0) {
            throw "Step failed with exit code $LASTEXITCODE: $Title"
        }
    } finally {
        Pop-Location
    }
}

Run-Step "[1/6] Backend Black + Ruff" (Join-Path $Root "backend") {
    python -m black --check app tests evaluation
    python -m ruff check app tests evaluation
}

Run-Step "[2/6] Backend Mypy" (Join-Path $Root "backend") {
    python -m mypy app evaluation
}

Run-Step "[3/6] Backend Vulture" (Join-Path $Root "backend") {
    python -m vulture app vulture_whitelist.py --min-confidence 90 --exclude app/orchestration/events.py
}

Run-Step "[4/6] Backend 架构边界 & 属性测试 & 红线门禁" (Join-Path $Root "backend") {
    python -m pytest --no-cov -q `
        tests/test_architecture_boundaries.py `
        tests/test_property_invariants.py `
        tests/test_dependency_policy.py `
        tests/test_ci_selection.py
}

Run-Step "[5/6] Frontend ESLint + vue-tsc" (Join-Path $Root "frontend") {
    npm run lint
    npm run type-check
}

Run-Step "[6/6] Frontend Knip" (Join-Path $Root "frontend") {
    npm run deadcode
}

Write-Host "fast-gate 全部通过！" -ForegroundColor Green
