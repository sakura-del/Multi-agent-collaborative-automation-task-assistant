"""后端轻量双语国际化（zh-CN / en）工具：

统一解析请求头 ``Accept-Language`` 与用户持久化偏好 ``preferred_locale``，
并为账号生命周期邮件（验证/OTP/重置）、定时追踪汇报与 AI 助手系统提示提供双语渲染。
"""

from __future__ import annotations

from typing import Literal

SupportedLocale = Literal["zh-CN", "en"]
DEFAULT_LOCALE: SupportedLocale = "zh-CN"


def normalize_locale(raw: str | None) -> SupportedLocale | None:
    """将常见语言标签归一化为系统支持的 ``zh-CN`` 或 ``en``。"""
    if not raw:
        return None
    for part in str(raw).split(","):
        token = part.split(";", 1)[0].strip().lower()
        if not token:
            continue
        if token == "en" or token.startswith("en-") or token.startswith("en_"):
            return "en"
        if token == "zh" or token.startswith("zh-") or token.startswith("zh_"):
            return "zh-CN"
    return None


def resolve_locale(
    accept_language: str | None = None,
    user_locale: str | None = None,
) -> SupportedLocale:
    """按请求头 > 用户持久化偏好 > 默认 zh-CN 解析当前操作语言。"""
    return normalize_locale(accept_language) or normalize_locale(user_locale) or DEFAULT_LOCALE


def _public_prefix(locale: SupportedLocale) -> str:
    return "/en" if locale == "en" else ""


def render_verify_email(
    base_url: str, token: str, ttl_hours: int, locale: SupportedLocale
) -> tuple[str, str]:
    """渲染邮箱验证邮件（返回 ``(subject, body)``）。"""
    clean_base = base_url.rstrip("/")
    url = f"{clean_base}{_public_prefix(locale)}/verify-email?token={token}"
    if locale == "en":
        return (
            "Verify your email · VeriPaper",
            (
                "Hello,\n\n"
                "Please click the link below to verify your email address:\n\n"
                f"{url}\n\n"
                f"This link expires in {ttl_hours} hours and can only be used once. "
                "If you did not request this, you can safely ignore this email."
            ),
        )
    return (
        "验证你的邮箱",
        (
            "你好，请点击下面的链接完成邮箱验证：\n\n"
            f"{url}\n\n"
            f"该链接 {ttl_hours} 小时内有效，且只能使用一次。如非本人操作，请忽略本邮件。"
        ),
    )


def render_reset_email(
    base_url: str, token: str, ttl_hours: int, locale: SupportedLocale
) -> tuple[str, str]:
    """渲染密码重置邮件（返回 ``(subject, body)``）。"""
    clean_base = base_url.rstrip("/")
    url = f"{clean_base}{_public_prefix(locale)}/password-reset?token={token}"
    if locale == "en":
        return (
            "Reset your password · VeriPaper",
            (
                "Hello,\n\n"
                "We received a request to reset your VeriPaper password. "
                "Click the link below to set a new password:\n\n"
                f"{url}\n\n"
                f"This link expires in {ttl_hours} hours and can only be used once. "
                "If you did not request this, you can safely ignore this email."
            ),
        )
    return (
        "重置你的密码",
        (
            "你好，我们收到了你的密码重置请求，请点击下面的链接设置新密码：\n\n"
            f"{url}\n\n"
            f"该链接 {ttl_hours} 小时内有效，且只能使用一次。如非本人操作，请忽略本邮件。"
        ),
    )


def render_otp_email(
    base_url: str, code: str, magic_token: str, locale: SupportedLocale
) -> tuple[str, str]:
    """渲染邮箱免密登录验证码 + 一键链接邮件。"""
    clean_base = base_url.rstrip("/")
    magic_link = f"{clean_base}{_public_prefix(locale)}/login?magic_token={magic_token}"
    if locale == "en":
        return (
            "Your VeriPaper sign-in code",
            (
                "Hello,\n\n"
                f"Your VeriPaper verification code is: {code}\n"
                "(Valid for 10 minutes. Do not share this code with anyone.)\n\n"
                "Or click the link below to sign in immediately:\n"
                f"{magic_link}\n\n"
                "If you did not request this, please ignore this email."
            ),
        )
    return (
        "VeriPaper 登录验证码",
        (
            f"您好，\n\n"
            f"您的 VeriPaper 登录验证码为：{code}\n"
            f"（10 分钟内有效，请勿泄露给他人）\n\n"
            f"您也可以直接点击下方链接一键登录工作台：\n"
            f"{magic_link}\n\n"
            f"如非本人操作，请忽略此邮件。"
        ),
    )


def render_refresh_notify_email(
    *,
    base_url: str,
    task_id: str,
    task_title: str,
    new_count: int,
    new_titles: list[str],
    locale: SupportedLocale,
) -> tuple[str, str]:
    """渲染定时增量检索邮件通知。"""
    link = f"{base_url.rstrip('/')}/tasks/{task_id}"
    titles = "\n".join(f"- {title}" for title in new_titles[:5])
    if locale == "en":
        return (
            f'[VeriPaper] "{task_title}": {new_count} new paper(s) found',
            (
                f'Your scheduled literature tracker for "{task_title}" found {new_count} new paper(s).\n\n'
                f"{titles}\n\n"
                f"View full summary and new references: {link}\n\n"
                "(This is an automated scheduled refresh digest. You can adjust or disable notifications in the task page.)"
            ),
        )
    return (
        f"【VeriPaper】《{task_title}》新增 {new_count} 篇证据",
        (
            f"《{task_title}》本期新增 {new_count} 篇文献。\n\n"
            f"{titles}\n\n"
            f"完整摘要与新增文献清单：{link}\n\n"
            "（这是定时重跑的汇报邮件；可在任务详情页关闭排期或改为不发邮件。）"
        ),
    )
