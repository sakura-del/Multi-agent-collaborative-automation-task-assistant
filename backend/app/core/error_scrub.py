"""异常上报脱敏（Issue #168）。

**硬约束**：异常与堆栈在写入 `error_report` 表之前必须经过本模块。
前端在上报前也会做一次同样的脱敏（`frontend/src/utils/error-scrub.ts`），
后端再脱敏一次是「不信任客户端」的纵深防御：任何人可以直接 POST 上报接口。

脱敏范围：
- 认证头：`Authorization: Bearer ...`、Cookie、`X-API-Key` 等；
- 常见密钥格式：OpenAI `sk-`、GitHub `ghp_`、Google `AIza`、JWT、PEM 私钥；
- URL/表单里的 `token=...`、`api_key=...`、`password=...` 等查询参数；
- 字典里键名命中敏感词的整段值（递归处理，限制深度）；
- 超长文本截断（消息/堆栈有长度上限，避免一条异常撑爆行）。
"""

from __future__ import annotations

import hashlib
import re
from typing import Any

REDACTED = "[REDACTED]"

#: 键名命中以下正则时，整个值替换为 [REDACTED]（递归作用在 dict 上）
SENSITIVE_KEY_RE = re.compile(
    r"(authorization|cookie|set-cookie|token|secret|password|passwd|api[_-]?key|apikey|"
    r"credential|private[_-]?key|session[_-]?id|byok|pem)",
    re.IGNORECASE,
)

_BEARER_RE = re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}")
_OPENAI_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{8,}")
_GITHUB_RE = re.compile(r"\bgh[pousr]_[A-Za-z0-9]{10,}")
_GOOGLE_RE = re.compile(r"\bAIza[0-9A-Za-z_-]{10,}")
_PEM_RE = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----",
    re.DOTALL,
)
_QUERY_SECRET_RE = re.compile(
    r"(?i)([?&](?:token|key|api[_-]?key|apikey|secret|password|access_token|refresh_token)=)[^&#\s]+"
)

#: 归一化指纹时抹掉的易变片段（UUID / 长十六进制 / 纯数字 ID）
_UUID_RE = re.compile(
    r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"
)
_LONG_HEX_RE = re.compile(r"\b[0-9a-fA-F]{12,}\b")
_LONG_NUMBER_RE = re.compile(r"\b\d{5,}\b")


def scrub_text(value: str | None, *, max_chars: int = 4000) -> str:
    """对单段文本做密钥擦除与截断；None/空串安全返回空串。"""
    if not value:
        return ""
    text = str(value)
    text = _PEM_RE.sub("[REDACTED-PRIVATE-KEY]", text)
    text = _BEARER_RE.sub(f"Bearer {REDACTED}", text)
    text = _JWT_RE.sub(REDACTED, text)
    text = _OPENAI_RE.sub(REDACTED, text)
    text = _GITHUB_RE.sub(REDACTED, text)
    text = _GOOGLE_RE.sub(REDACTED, text)
    text = _QUERY_SECRET_RE.sub(lambda m: f"{m.group(1)}{REDACTED}", text)
    if len(text) > max_chars:
        text = f"{text[:max_chars]}…(truncated)"
    return text


def scrub_value(value: Any, *, depth: int = 0) -> Any:
    """递归脱敏任意 JSON 值；深度/元素数量受限，防止恶意嵌套 payload。"""
    if depth > 6:
        return "[TRUNCATED-DEPTH]"
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for index, (key, item) in enumerate(value.items()):
            if index >= 20:
                result["..."] = "[TRUNCATED]"
                break
            key_text = str(key)
            if SENSITIVE_KEY_RE.search(key_text):
                result[key_text] = REDACTED
            else:
                result[key_text] = scrub_value(item, depth=depth + 1)
        return result
    if isinstance(value, (list, tuple)):
        return [scrub_value(item, depth=depth + 1) for item in list(value)[:20]]
    if isinstance(value, str):
        return scrub_text(value, max_chars=1000)
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return scrub_text(str(value), max_chars=500)


def scrub_context(value: Any) -> Any:
    """脱敏附加上下文（前端上报的 context / 后端采集的请求元信息）。"""
    return scrub_value(value)


def fingerprint_of(
    *,
    source: str,
    error_type: str,
    message: str,
    route: str | None = None,
) -> str:
    """生成聚合指纹：同一来源 + 异常类型 + 路由 + 归一化消息 → 同一组。

    归一化会抹掉 UUID/长十六进制/长数字，避免「同一个 bug 因为消息里带
    task id 被拆成 N 组」——这是异常聚合面板能否用于排障的关键。
    """
    normalized = scrub_text(message, max_chars=500)
    normalized = _UUID_RE.sub("<id>", normalized)
    normalized = _LONG_HEX_RE.sub("<hex>", normalized)
    normalized = _LONG_NUMBER_RE.sub("<num>", normalized)
    normalized = re.sub(r"\s+", " ", normalized).strip().lower()
    raw = f"{source}|{error_type}|{route or ''}|{normalized}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]
