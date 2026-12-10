"""LLM 跨厂商降级链演练（Issue #165）。

在**生产容器内**运行：把主模型实例的 base_url 临时指向一个不可达端口，模拟
主厂商网关故障，验证 ``LLMManager.chat()`` 能自动降级到 ``fallback_chain`` 里的
异构厂商模型并返回结果。

用法（容器内执行；不修改任何配置文件，不重启服务）::

    docker compose exec -T backend python3 - < backend/scripts/drill_llm_fallback.py

安全边界：
- 只在**当前进程内**篡改内存中的 base_url，不写 ``.env``、不影响正在服务的主进程；
- 使用最小 token 的 ping 请求，成本可忽略；
- 输出里不打印 API Key / Base URL 明文，只打印候选 ``provider/model``；
- 若 fallback_chain 为空或全部候选失败，退出码非 0，并打印 ``LLM_ERROR`` 详情。

演练通过判据：
1. ``forced_primary_unreachable=true`` 且 ``ok=true``；
2. ``response_model`` 属于 fallback_chain 中的模型；
3. 进程日志里出现 ``llm_fallback_triggered`` / ``llm_fallback_succeeded``。
"""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from typing import Any

from app.core.config import get_settings
from app.llm.factory import LLMManager


async def main() -> int:
    settings = get_settings()
    manager = LLMManager(settings.llm)
    primary_provider = settings.llm.default_provider
    report: dict[str, Any] = {
        "run_id": uuid.uuid4().hex[:8],
        "primary": f"{primary_provider}/{settings.llm.default_model}",
        "fallback_chain": [f"{provider}/{model}" for provider, model in manager._fallback_chain],
        "forced_primary_unreachable": True,
    }

    if not manager._fallback_chain:
        report["error"] = "fallback_chain 为空：请先在 LLM__FALLBACK_CHAIN 配置异构候选"
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 2

    # 演练时关闭重试，避免对不可达地址做 6 次指数退避（生产默认策略不变）
    manager._max_retries = 0
    manager._instances.clear()
    # 仅当前进程：把主厂商 base_url 指向本机不可达端口，模拟「主网关整体故障」
    manager._base_urls[primary_provider] = "http://127.0.0.1:9/v1"

    started = time.perf_counter()
    try:
        response = await manager.chat(
            [{"role": "user", "content": "ping"}],
            max_tokens=16,
        )
    except Exception as exc:  # 演练脚本需要打印原始异常类型与错误码
        report.update(
            {
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
                "error_code": getattr(exc, "error_code", None),
            }
        )
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 1

    report.update(
        {
            "ok": True,
            "elapsed_seconds": round(time.perf_counter() - started, 2),
            "response_model": getattr(response, "model", None),
            "content_preview": (getattr(response, "content", "") or "")[:80],
        }
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
