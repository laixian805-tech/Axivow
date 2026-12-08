"""一次性端点注册码（默认 15 分钟 TTL，单次消费，仅存哈希）。

控制面在需要把新端点快速接入但不想直接长期流转管理员会话或长期设备令牌时，
由具备 MANAGE_USERS 权限的管理员签发一次性注册码；明文只在签发时返回一次，
磁盘只持久化 SHA-256 哈希（文件权限 0600）。端点凭注册码调用 ``POST /api/devices/redeem``
换取绑定后的设备令牌，换取成功后注册码立即标记为已使用，防重放。
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from services.ingestion_service import IngestError

DEFAULT_TTL_SECONDS = 900
MIN_TTL_SECONDS = 60
MAX_TTL_SECONDS = 3600
MAX_STORED_CODES = 500
ISSUE_FIELDS = {"label", "host_id", "ttl_seconds"}
REDEEM_FIELDS = {"code", "label", "host_id"}


def _hash_code(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def _parse_time(value: str) -> datetime:
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _status(record: dict, now: datetime) -> str:
    if record.get("revoked_at"):
        return "revoked"
    if record.get("used_at"):
        return "used"
    if now >= _parse_time(record["expires_at"]):
        return "expired"
    return "active"


def _sanitize(record: dict, now: datetime) -> dict:
    return {
        "code_id": record["code_id"],
        "label": record.get("label"),
        "host_id": record.get("host_id"),
        "created_by": record["created_by"],
        "created_at": record["created_at"],
        "expires_at": record["expires_at"],
        "status": _status(record, now),
        "used_at": record.get("used_at"),
        "device_id": record.get("device_id"),
        "revoked_at": record.get("revoked_at"),
    }


def _clean_optional(value: object, *, max_len: int, err: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise IngestError(err, 400)
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_len:
        raise IngestError(err, 400)
    return cleaned


class EnrollmentCodeService:
    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self._lock = threading.Lock()

    def _load(self) -> list[dict]:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return []
        return raw if isinstance(raw, list) else []

    def _save(self, records: list[dict]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        trimmed = records[-MAX_STORED_CODES:]
        temp = self.path.with_suffix(".tmp")
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(trimmed, handle, ensure_ascii=False)
        os.chmod(temp, 0o600)
        os.replace(temp, self.path)

    def issue(self, body: object, *, actor_id: str, now: datetime | None = None) -> dict:
        if body is None:
            body = {}
        if not isinstance(body, dict) or set(body) - ISSUE_FIELDS:
            raise IngestError("invalid_enrollment_code_input", 400)
        ttl = body.get("ttl_seconds", DEFAULT_TTL_SECONDS)
        if not isinstance(ttl, int) or isinstance(ttl, bool) or not (MIN_TTL_SECONDS <= ttl <= MAX_TTL_SECONDS):
            raise IngestError("invalid_ttl_seconds", 400)
        label = _clean_optional(body.get("label"), max_len=120, err="invalid_label")
        host_id = _clean_optional(body.get("host_id"), max_len=160, err="invalid_host_id")
        stamp = now or datetime.now(timezone.utc)
        expires = stamp + timedelta(seconds=ttl)
        code_id = "enrc_" + uuid.uuid4().hex[:12]
        code = "asgp_enroll_" + secrets.token_urlsafe(24)
        record = {
            "code_id": code_id,
            "code_hash": _hash_code(code),
            "label": label,
            "host_id": host_id,
            "created_by": actor_id,
            "created_at": stamp.isoformat(),
            "expires_at": expires.isoformat(),
            "used_at": None,
            "device_id": None,
            "revoked_at": None,
            "revoked_by": None,
        }
        with self._lock:
            records = self._load()
            records.append(record)
            self._save(records)
        return {
            "code_id": code_id,
            "code": code,
            "label": label,
            "host_id": host_id,
            "ttl_seconds": ttl,
            "created_at": record["created_at"],
            "expires_at": record["expires_at"],
            "status": "active",
        }

    def list(self, *, now: datetime | None = None) -> list[dict]:
        stamp = now or datetime.now(timezone.utc)
        with self._lock:
            records = self._load()
        return [_sanitize(rec, stamp) for rec in reversed(records)]

    def revoke(self, code_id: str, *, actor_id: str, now: datetime | None = None) -> dict:
        stamp = now or datetime.now(timezone.utc)
        with self._lock:
            records = self._load()
            target = next((rec for rec in records if rec["code_id"] == code_id), None)
            if target is None:
                raise IngestError("unknown_enrollment_code", 404)
            if target.get("used_at"):
                raise IngestError("enrollment_code_already_used", 409)
            if not target.get("revoked_at"):
                target["revoked_at"] = stamp.isoformat()
                target["revoked_by"] = actor_id
                self._save(records)
            return _sanitize(target, stamp)

    def redeem(self, body: object, *, devices, now: datetime | None = None) -> dict:
        if not isinstance(body, dict) or set(body) - REDEEM_FIELDS:
            raise IngestError("invalid_redeem_input", 400)
        raw_code = body.get("code")
        if not isinstance(raw_code, str) or not raw_code.strip():
            raise IngestError("invalid_enrollment_code", 401)
        req_label = _clean_optional(body.get("label"), max_len=120, err="invalid_label")
        req_host = _clean_optional(body.get("host_id"), max_len=160, err="invalid_host_id")
        digest = _hash_code(raw_code.strip())
        stamp = now or datetime.now(timezone.utc)
        with self._lock:
            records = self._load()
            matched = None
            for rec in records:
                if hmac.compare_digest(rec.get("code_hash", ""), digest):
                    matched = rec
            if matched is None or matched.get("revoked_at"):
                raise IngestError("invalid_enrollment_code", 401)
            if matched.get("used_at"):
                raise IngestError("enrollment_code_already_used", 409)
            if stamp >= _parse_time(matched["expires_at"]):
                raise IngestError("enrollment_code_expired", 410)
            bound_label = matched.get("label")
            if bound_label and req_label and req_label != bound_label:
                raise IngestError("enrollment_label_mismatch", 400)
            effective_label = bound_label or req_label
            if not effective_label:
                raise IngestError("enrollment_label_required", 400)
            bound_host = matched.get("host_id")
            if bound_host and req_host and req_host != bound_host:
                raise IngestError("enrollment_host_mismatch", 400)
            effective_host = bound_host or req_host
            device_id, token = devices.enroll(label=effective_label)
            if effective_host:
                devices.set_host(device_id=device_id, host_id=effective_host)
            matched["used_at"] = stamp.isoformat()
            matched["device_id"] = device_id
            matched["label"] = effective_label
            matched["host_id"] = effective_host
            self._save(records)
        return {
            "device_id": device_id,
            "token": token,
            "label": effective_label,
            "host_id": effective_host,
            "code_id": matched["code_id"],
        }
