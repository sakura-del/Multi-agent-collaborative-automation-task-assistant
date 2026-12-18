"""站内用户反馈附件受控存储与签名访问服务（支持图片与 MP4/WebM 视频）。"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote
from uuid import UUID, uuid4

import anyio
from fastapi import UploadFile

from app.core.config import StorageConfig, get_settings
from app.core.exceptions import ForbiddenException, NotFoundException, ValidationException
from app.knowledge.services.document_storage import _build_s3_client

MAX_ATTACHMENTS_PER_FEEDBACK = 5
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_VIDEO_BYTES = 30 * 1024 * 1024  # 30 MB
_READ_CHUNK_SIZE = 1024 * 1024

AttachmentKind = Literal["image", "video"]

_EXT_META: dict[str, tuple[AttachmentKind, str, int]] = {
    ".png": ("image", "image/png", MAX_IMAGE_BYTES),
    ".jpg": ("image", "image/jpeg", MAX_IMAGE_BYTES),
    ".jpeg": ("image", "image/jpeg", MAX_IMAGE_BYTES),
    ".webp": ("image", "image/webp", MAX_IMAGE_BYTES),
    ".gif": ("image", "image/gif", MAX_IMAGE_BYTES),
    ".mp4": ("video", "video/mp4", MAX_VIDEO_BYTES),
    ".webm": ("video", "video/webm", MAX_VIDEO_BYTES),
}

_STORAGE_KEY_RE = re.compile(
    r"^[0-9a-f-]{32,36}/feedback/[0-9a-f]{32}\.(png|jpg|jpeg|webp|gif|mp4|webm)$"
)


@dataclass(frozen=True)
class StoredFeedbackAttachment:
    """落盘后的反馈附件元数据。"""

    id: str
    filename: str
    content_type: str
    kind: AttachmentKind
    size: int
    storage_key: str


class FeedbackAttachmentStorage:
    """反馈附件存储：本地 `upload_root/<user_id>/feedback/<uuid><ext>` 或同构 S3 对象键。"""

    def __init__(
        self,
        root: str | Path | None = None,
        *,
        config: StorageConfig | None = None,
    ) -> None:
        settings = get_settings()
        self.config = config or settings.storage
        self.backend = (self.config.backend or "local").strip().lower()
        self.root = Path(root or settings.app.upload_root).resolve()
        self._tmp_dir = self.root / ".tmp"
        self._tmp_dir.mkdir(parents=True, exist_ok=True)
        self._signing_secret = settings.jwt_secret_key.encode("utf-8")
        if self.backend == "s3" and not self.config.s3_bucket:
            raise ValidationException("S3 存储未配置：请设置 STORAGE__S3_BUCKET")
        self._s3: Any | None = None

    @property
    def _s3_client(self) -> Any:
        if self._s3 is None:
            self._s3 = _build_s3_client(self.config)
        return self._s3

    def _s3_object_key(self, storage_key: str) -> str:
        prefix = self.config.s3_prefix.strip("/")
        clean = storage_key.replace("\\", "/").lstrip("/")
        return f"{prefix}/{clean}" if prefix else clean

    @staticmethod
    def _validate_magic_bytes(extension: str, header: bytes) -> None:
        """按扩展名校验魔数，拒绝伪造扩展名的非法载荷。"""
        ok = False
        if extension == ".png":
            ok = header.startswith(b"\x89PNG\r\n\x1a\n")
        elif extension in {".jpg", ".jpeg"}:
            ok = header.startswith(b"\xff\xd8\xff")
        elif extension == ".webp":
            ok = len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP"
        elif extension == ".gif":
            ok = header.startswith((b"GIF87a", b"GIF89a"))
        elif extension == ".mp4":
            ok = len(header) >= 12 and header[4:8] == b"ftyp"
        elif extension == ".webm":
            ok = header.startswith(b"\x1a\x45\xdf\xa3")
        if not ok:
            raise ValidationException("文件内容与扩展名不匹配，请上传有效图片或 MP4/WebM 视频")

    @staticmethod
    def verify_user_owns_key(user_id: UUID, storage_key: str) -> None:
        """确认附件存储键格式合法且严格归属当前用户，防止越权绑定他人附件。"""
        if ".." in storage_key or not _STORAGE_KEY_RE.match(storage_key):
            raise ValidationException("反馈附件路径无效")
        if not storage_key.startswith(f"{user_id}/feedback/"):
            raise ForbiddenException("无权引用他人上传的反馈附件")

    async def save(self, user_id: UUID, upload: UploadFile) -> StoredFeedbackAttachment:
        """校验扩展名、大小与魔数并写入本地目录或 S3。"""
        original = Path(upload.filename or "").name.strip()
        if not original:
            raise ValidationException("文件名不能为空")
        extension = Path(original).suffix.lower()
        meta = _EXT_META.get(extension)
        if meta is None:
            raise ValidationException("仅支持 PNG/JPG/WebP/GIF 图片或 MP4/WebM 视频")

        kind, canonical_mime, max_bytes = meta
        limit_mb = max_bytes // (1024 * 1024)
        stem = uuid4().hex
        staging = self._tmp_dir / f"fb_{stem}{extension}"
        size = 0

        try:
            async with await anyio.open_file(staging, "wb") as output:
                while chunk := await upload.read(_READ_CHUNK_SIZE):
                    size += len(chunk)
                    if size > max_bytes:
                        await output.aclose()
                        staging.unlink(missing_ok=True)
                        raise ValidationException(
                            f"{'图片' if kind == 'image' else '视频'}大小不能超过 {limit_mb} MB"
                        )
                    await output.write(chunk)
            if size == 0:
                raise ValidationException("不能上传空文件")
            with staging.open("rb") as fh:
                header = fh.read(32)
            self._validate_magic_bytes(extension, header)
        except (ValidationException, OSError):
            staging.unlink(missing_ok=True)
            raise

        storage_key = f"{user_id}/feedback/{stem}{extension}"
        try:
            if self.backend == "s3":
                obj_key = self._s3_object_key(storage_key)
                await asyncio.to_thread(
                    self._s3_client.upload_file,
                    str(staging),
                    self.config.s3_bucket,
                    obj_key,
                    {"ContentType": canonical_mime},
                )
            else:
                target_dir = self.root / str(user_id) / "feedback"
                target_dir.mkdir(parents=True, exist_ok=True)
                target = target_dir / f"{stem}{extension}"
                staging.replace(target)
        finally:
            staging.unlink(missing_ok=True)

        return StoredFeedbackAttachment(
            id=stem,
            filename=original[:180],
            content_type=canonical_mime,
            kind=kind,
            size=size,
            storage_key=storage_key,
        )

    def _compute_sig(self, storage_key: str, expires: int, content_type: str, filename: str) -> str:
        msg = f"{storage_key}|{expires}|{content_type}|{filename}".encode()
        return hmac.new(self._signing_secret, msg, hashlib.sha256).hexdigest()

    def build_signed_url(
        self,
        storage_key: str,
        content_type: str,
        filename: str,
        *,
        expires_in: int = 900,
    ) -> str:
        """签发短期可访问 URL（供 <img> / <video> 标签直接渲染，无需额外 Bearer 头）。"""
        if self.backend == "s3":
            obj_key = self._s3_object_key(storage_key)
            return str(
                self._s3_client.generate_presigned_url(
                    "get_object",
                    Params={"Bucket": self.config.s3_bucket, "Key": obj_key},
                    ExpiresIn=expires_in,
                )
            )
        expires = int(time.time()) + expires_in
        sig = self._compute_sig(storage_key, expires, content_type, filename)
        return (
            "/api/v1/feedback/attachments/file"
            f"?key={quote(storage_key, safe='')}"
            f"&expires={expires}"
            f"&sig={sig}"
            f"&ct={quote(content_type, safe='')}"
            f"&name={quote(filename, safe='')}"
        )

    def verify_signed_params(
        self,
        storage_key: str,
        expires: int,
        sig: str,
        content_type: str,
        filename: str,
    ) -> None:
        """校验签名链接有效性与过期时间。"""
        if ".." in storage_key or not _STORAGE_KEY_RE.match(storage_key):
            raise ForbiddenException("无效的附件访问凭证")
        if expires < int(time.time()):
            raise ForbiddenException("附件链接已过期，请刷新页面后查看")
        expected = self._compute_sig(storage_key, expires, content_type, filename)
        if not hmac.compare_digest(expected, sig):
            raise ForbiddenException("附件签名校验失败")

    def resolve_local_file(self, storage_key: str) -> Path:
        """解析并校验本地附件文件在受控根目录内。"""
        if ".." in storage_key or not _STORAGE_KEY_RE.match(storage_key):
            raise NotFoundException("附件不存在")
        target = (self.root / storage_key).resolve()
        if not target.is_relative_to(self.root) or not target.is_file():
            raise NotFoundException("附件不存在")
        return target
