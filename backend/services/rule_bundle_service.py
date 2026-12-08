"""端点规则包的控制面侧：登记公钥验签、版本单调、按设备下发。

控制面只持有发布方公钥（环境变量 ASGP_BUNDLE_PUBLIC_KEY），不持有也不生成
任何私钥，与资产发布方验签保持同一信任模型。规则包只允许追加规则，字段白名单
与端点侧 ``endpoint/bundle.py`` 一致。
"""
from __future__ import annotations

import json
import os
import threading
from datetime import datetime, timezone
from pathlib import Path

from services.ed25519 import parse_public_key, parse_signature, verify_ed25519
from services.ingestion_service import IngestError

SHAPE = {"bundle_id", "serial", "issued_at", "expires_at", "rules", "signature"}
LIST_KEYS = ("deny_patterns", "ask_patterns", "shadow_deny_patterns", "redact_rules")
RULE_KEYS = set(LIST_KEYS) | {"redact_mode"}
MAX_PER_LIST = 64
MAX_BUNDLE_BYTES = 256 * 1024


def canonical(body: dict) -> bytes:
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


class RuleBundleService:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def _load(self) -> dict | None:
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def publish(self, bundle: object, actor_id: str) -> dict:
        key = os.environ.get("ASGP_BUNDLE_PUBLIC_KEY", "")
        public = parse_public_key(key) if key else None
        if public is None:
            raise IngestError("bundle_signing_not_configured", 409)
        if not isinstance(bundle, dict) or set(bundle) != SHAPE:
            raise IngestError("invalid_bundle_shape")
        if len(json.dumps(bundle, ensure_ascii=False).encode("utf-8")) > MAX_BUNDLE_BYTES:
            raise IngestError("bundle_too_large", 413)
        signature = parse_signature(bundle["signature"])
        body = {k: v for k, v in bundle.items() if k != "signature"}
        if signature is None or not verify_ed25519(public, canonical(body), signature):
            raise IngestError("bundle_signature_invalid", 400)
        serial = bundle["serial"]
        if not isinstance(serial, int) or isinstance(serial, bool) or serial < 1:
            raise IngestError("invalid_bundle_serial")
        try:
            expires = datetime.fromisoformat(str(bundle["expires_at"]).replace("Z", "+00:00"))
        except ValueError:
            raise IngestError("invalid_bundle_expiry")
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if expires <= datetime.now(timezone.utc):
            raise IngestError("bundle_expired", 400)
        rules = bundle["rules"]
        if not isinstance(rules, dict) or set(rules) - RULE_KEYS:
            raise IngestError("invalid_bundle_rules")
        for name in LIST_KEYS:
            value = rules.get(name, [])
            if not isinstance(value, list) or len(value) > MAX_PER_LIST:
                raise IngestError("invalid_bundle_rules")
        if rules.get("redact_mode", "observe") not in ("observe", "redact"):
            raise IngestError("invalid_bundle_rules")
        with self._lock:
            current = self._load()
            if current and serial <= current["serial"]:
                raise IngestError("bundle_serial_not_newer", 409)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temp = self.path.with_suffix(".tmp")
            temp.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
            os.replace(temp, self.path)
        return {"bundle_id": bundle["bundle_id"], "serial": serial,
                "expires_at": bundle["expires_at"], "published_by": actor_id}

    def summary(self) -> dict:
        bundle = self._load()
        if bundle is None:
            return {"published": False, "signing_configured": bool(os.environ.get("ASGP_BUNDLE_PUBLIC_KEY"))}
        return {
            "published": True,
            "signing_configured": bool(os.environ.get("ASGP_BUNDLE_PUBLIC_KEY")),
            "bundle_id": bundle["bundle_id"], "serial": bundle["serial"],
            "issued_at": bundle["issued_at"], "expires_at": bundle["expires_at"],
            "rule_counts": {name: len(bundle["rules"].get(name, [])) for name in LIST_KEYS},
            "redact_mode": bundle["rules"].get("redact_mode", "observe"),
        }

    def fetch(self, have_serial: int | None) -> dict:
        bundle = self._load()
        if bundle is None:
            raise IngestError("no_rule_bundle", 404)
        if have_serial is not None and have_serial >= bundle["serial"]:
            return {"status": "current", "serial": bundle["serial"]}
        return {"status": "update", "bundle": bundle}
