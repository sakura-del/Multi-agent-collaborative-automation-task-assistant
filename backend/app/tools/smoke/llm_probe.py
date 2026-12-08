"""部署后平台 LLM 轻量探针（Issue #112）。

## 为什么不放进 `/health/ready`

`/health/ready` 会被容器编排高频轮询：往里塞真实模型调用会持续烧 token，
且外部网关抖动会把「容器本身健康」误判成「服务挂了」（见 health.py 文档）。
本探针只在**部署流水线**里显式执行一次，用 `max_tokens=1` 的真实调用验证
「平台默认路由能打通」，把 400/404 这类配置错配挡在发布门禁里。

## 为什么只打主模型、不走降级链

Issue #112 的事故是「主模型 provider/model 错配 → 400」。若走
`LLMManager.chat()` 的降级链，主模型失败会被备用模型掩盖，探针就失去意义。
这里直接 `get_primary()` 打主模型：失败即失败。

用法（在 backend 容器内，由 `deploy.yml` 在健康检查之后调用）：

    python -m app.tools.smoke.llm_probe

退出码 0 = 通过；1 = 失败（stderr 打印 `SMOKE FAILED: 平台默认 LLM 路由异常...`）。
"""

from __future__ import annotations

import asyncio
import sys

from app.core.config import settings
from app.llm.factory import LLMManager
from app.llm.models import Message, MessageRole

_PROBE_PROMPT = "ping"
_PROBE_MAX_TOKENS = 1


async def probe_platform_llm() -> str:
    """真实调用平台默认模型（max_tokens=1），返回输出摘要（便于日志留痕）。"""
    manager = LLMManager(settings.llm)
    client = manager.get_primary()
    message = Message(role=MessageRole.USER, content=_PROBE_PROMPT)
    response = await client.chat(
        [message],
        max_tokens=_PROBE_MAX_TOKENS,
        temperature=0,
    )
    return (getattr(response, "content", "") or "")[:20]


def main() -> int:
    try:
        output = asyncio.run(probe_platform_llm())
    except Exception as exc:
        print(
            "SMOKE FAILED: 平台默认 LLM 路由异常" f"（{type(exc).__name__}: {exc}）",
            file=sys.stderr,
        )
        return 1
    print(f"SMOKE OK: platform llm reachable（output_chars={len(output)}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
