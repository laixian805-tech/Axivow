import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "scripts"))

import sign_rule_bundle as signer  # noqa: E402
from endpoint import bundle as endpoint_bundle  # noqa: E402
from endpoint.hook import capture  # noqa: E402
from endpoint.outbox import Outbox  # noqa: E402
from endpoint.redaction import apply_redact_rules  # noqa: E402
from endpoint.selfprotect import check as self_protect_check  # noqa: E402
from test_console_auth import api, admin_token, call  # noqa: E402,F401
from test_v1_ingest import setup_device  # noqa: E402

SEED = bytes(range(32))
PUBLIC = signer.public_key_of(SEED).hex()
AWS_PATTERN = r"AKIA[A-Z0-9]{16}"
FAKE_AWS = "AKIAABCDEFGHIJKLMNOP"


def config(tmp_path, name="ep", **extra):
    return {
        "state_dir": str(tmp_path / name),
        "product_versions": {"claude-code": "2.1.152", "codex": "0.166.0"},
        "verified_decisions": {"claude-code": "2.1.152", "codex": "0.166.0"},
        "fail_mode": "deny",
        **extra,
    }


def pre(tool_input, session="s1", call_id="c1", tool="Bash"):
    return {"hook_event_name": "PreToolUse", "session_id": session, "tool_name": tool,
            "tool_input": tool_input, "tool_use_id": call_id}


def last_summary(tmp_path, name="ep"):
    box = Outbox(tmp_path / name)
    try:
        row = box.db.execute("SELECT payload FROM outbox WHERE endpoint LIKE '%/intents' ORDER BY seq DESC").fetchone()
        return json.loads(json.loads(row["payload"])["params_summary"]), row["payload"]
    finally:
        box.close()


# ---------- Ed25519 signing tool & endpoint verifier ----------

def test_signer_matches_rfc8032_vector_and_both_verifiers_agree():
    seed = bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
    assert signer.public_key_of(seed).hex() == "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
    assert signer.sign_message(seed, b"").hex() == (
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b")


def test_endpoint_verifier_is_an_exact_copy_of_backend_verifier():
    backend = (ROOT / "backend/services/ed25519.py").read_text(encoding="utf-8")
    endpoint = (ROOT / "endpoint/ed25519_verify.py").read_text(encoding="utf-8")
    assert backend == endpoint


def make(rules, serial=1, ttl=24, now=None):
    return signer.make_bundle(SEED, rules, serial=serial, ttl_hours=ttl, now=now)


def test_bundle_verify_rejects_tamper_expiry_bad_shape_and_unknown_rule_keys():
    good = make({"deny_patterns": ["X"]})
    assert endpoint_bundle.verify(good, PUBLIC) == {"deny_patterns": ["X"]}
    tampered = json.loads(json.dumps(good))
    tampered["rules"]["deny_patterns"] = []
    with pytest.raises(endpoint_bundle.BundleError) as err:
        endpoint_bundle.verify(tampered, PUBLIC)
    assert err.value.kind == "signature_invalid"
    old = make({"deny_patterns": ["X"]}, now=datetime.now(timezone.utc) - timedelta(days=3), ttl=1)
    with pytest.raises(endpoint_bundle.BundleError) as err:
        endpoint_bundle.verify(old, PUBLIC)
    assert err.value.kind == "expired"
    with pytest.raises(endpoint_bundle.BundleError) as err:
        endpoint_bundle.verify({"bundle_id": "x"}, PUBLIC)
    assert err.value.kind == "bad_shape"
    with pytest.raises(endpoint_bundle.BundleError) as err:
        endpoint_bundle.verify(make({"allow_everything": ["*"]}), PUBLIC)
    assert err.value.kind == "bad_rules"
    other = signer.public_key_of(bytes([7]) * 32).hex()
    with pytest.raises(endpoint_bundle.BundleError) as err:
        endpoint_bundle.verify(good, other)
    assert err.value.kind == "signature_invalid"


def test_hook_applies_verified_bundle_and_required_bundle_fails_closed(tmp_path):
    cfg = config(tmp_path, bundle_public_key=PUBLIC)
    state = Path(cfg["state_dir"])
    state.mkdir(parents=True)
    (state / "rule_bundle.json").write_text(json.dumps(make({"deny_patterns": ["EVIL_CMD"]})))
    out = json.loads(capture(cfg, "claude-code", pre({"command": "echo EVIL_CMD"})))
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny"
    allowed = json.loads(capture(cfg, "claude-code", pre({"command": "echo ok"}, call_id="c2")))
    assert allowed["hookSpecificOutput"]["permissionDecision"] == "allow"

    # Unsigned/forged file: ignored when optional, fail-closed when required.
    forged = make({"deny_patterns": ["EVIL_CMD"]})
    forged["rules"]["deny_patterns"].append("EXTRA")
    (state / "rule_bundle.json").write_text(json.dumps(forged))
    ignored = json.loads(capture(cfg, "claude-code", pre({"command": "echo EVIL_CMD"}, call_id="c3")))
    assert ignored["hookSpecificOutput"]["permissionDecision"] == "allow"
    with pytest.raises(ValueError, match="rule_bundle_signature_invalid"):
        capture(dict(cfg, bundle_required=True), "claude-code", pre({"command": "x"}, call_id="c4"))
    missing = dict(cfg, state_dir=str(tmp_path / "nobundle"), bundle_required=True)
    with pytest.raises(ValueError, match="rule_bundle_missing"):
        capture(missing, "claude-code", pre({"command": "x"}, call_id="c5"))


# ---------- redact ----------

def test_apply_redact_rules_replaces_values_only_and_reports_hash_not_pattern():
    params = {"command": f"echo {FAKE_AWS} {FAKE_AWS}", "n": 3, "nested": ["x", f"k={FAKE_AWS}"]}
    rewritten, matches = apply_redact_rules(params, [{"rule_id": "aws key", "regex": AWS_PATTERN}])
    assert FAKE_AWS not in json.dumps(rewritten)
    assert rewritten["command"] == "echo [redacted:aws_key] [redacted:aws_key]"
    assert rewritten["n"] == 3
    assert matches[0]["count"] == 3 and AWS_PATTERN not in json.dumps(matches)
    # invalid / oversized patterns are skipped, never raise.
    assert apply_redact_rules({"a": "b"}, [{"regex": "("}, {"regex": "x" * 999}, "junk"])[1] == []


def test_redact_modes_observe_unverified_rewrite_and_codex_never_rewrites(tmp_path):
    rules = [{"rule_id": "aws", "regex": AWS_PATTERN}]
    command = {"command": f"echo {FAKE_AWS}"}

    observe = config(tmp_path, "obs", redact_rules=rules, redact_mode="observe")
    out = json.loads(capture(observe, "claude-code", pre(command)))
    assert "updatedInput" not in out["hookSpecificOutput"]
    summary, raw = last_summary(tmp_path, "obs")
    assert summary["would_redact"] is True and FAKE_AWS not in raw

    unverified = config(tmp_path, "unv", redact_rules=rules, redact_mode="redact")
    out = json.loads(capture(unverified, "claude-code", pre(command)))
    assert "updatedInput" not in out["hookSpecificOutput"]
    assert last_summary(tmp_path, "unv")[0]["redact_unverified"] is True

    verified = config(tmp_path, "ver", redact_rules=rules, redact_mode="redact",
                      verified_rewrite={"claude-code": "2.1.152"})
    out = json.loads(capture(verified, "claude-code", pre(command)))
    assert out["hookSpecificOutput"]["permissionDecision"] == "allow"
    assert out["hookSpecificOutput"]["updatedInput"] == {"command": "echo [redacted:aws]"}
    summary, raw = last_summary(tmp_path, "ver")
    assert summary["redacted"] is True and FAKE_AWS not in raw

    codex = config(tmp_path, "cdx", redact_rules=rules, redact_mode="redact",
                   verified_rewrite={"codex": "0.166.0"})
    out = json.loads(capture(codex, "codex", pre(command)))
    assert "updatedInput" not in out["hookSpecificOutput"]

    denied = config(tmp_path, "den", redact_rules=rules, redact_mode="redact", deny_patterns=["echo"],
                    verified_rewrite={"claude-code": "2.1.152"})
    out = json.loads(capture(denied, "claude-code", pre(command)))
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert "updatedInput" not in out["hookSpecificOutput"]


# ---------- self protection ----------

@pytest.mark.parametrize("tool,params,hit", [
    ("Bash", {"command": "rm -rf ~/.asgp"}, True),
    ("Bash", {"command": "systemctl stop asgp-audit-collector"}, True),
    ("Bash", {"command": "echo x > /home/u/.asgp/endpoint/config.json"}, True),
    ("Bash", {"command": "sed -i s/a/b/ ~/.asgp/endpoint/config.json"}, True),
    ("Write", {"file_path": "/home/u/.asgp/endpoint/config.json", "content": "x"}, True),
    ("Bash", {"command": "cat ~/.asgp/endpoint/config.json"}, False),
    ("Bash", {"command": "ls -la ~/.asgp && grep -r token ~/.asgp"}, False),
    ("Bash", {"command": "rm -rf node_modules"}, False),
    ("Write", {"file_path": "/home/u/project/readme.md", "content": "x"}, False),
])
def test_self_protect_matrix(tool, params, hit):
    assert bool(self_protect_check(tool, params)) is hit


def test_self_protect_denies_when_enforcing_and_records_when_observing(tmp_path):
    attack = {"command": "rm -rf ~/.asgp"}
    enforcing = config(tmp_path, "enf")
    out = json.loads(capture(enforcing, "claude-code", pre(attack)))
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert "self-protection" in out["hookSpecificOutput"]["permissionDecisionReason"]

    observing = config(tmp_path, "obs", fail_mode="observe")
    assert capture(observing, "claude-code", pre(attack)) == ""
    summary, _ = last_summary(tmp_path, "obs")
    assert summary["shadow_would_block"] is True
    assert summary["shadow_matches"][0]["rule_id"] == "asgp-self-protect"

    disabled = config(tmp_path, "off", self_protect=False)
    out = json.loads(capture(disabled, "claude-code", pre(attack)))
    assert out["hookSpecificOutput"]["permissionDecision"] == "allow"

    reading = json.loads(capture(enforcing, "claude-code", pre({"command": "cat ~/.asgp/endpoint/config.json"}, call_id="c9")))
    assert reading["hookSpecificOutput"]["permissionDecision"] == "allow"


# ---------- control plane: bundle publish / fetch ----------

def test_bundle_publish_fetch_and_endpoint_refresh(api, admin_token, monkeypatch, tmp_path):
    dev = setup_device(api, admin_token, "bundle-01")
    good = make({"deny_patterns": ["EVIL_CMD"]}, serial=1)

    # Not configured -> 409 (control plane never accepts unverifiable bundles).
    monkeypatch.delenv("ASGP_BUNDLE_PUBLIC_KEY", raising=False)
    r = call(api.base, "POST", "/api/v1/policies/endpoint-rule-bundle", token=admin_token, body=good)
    assert r.status_code == 409

    monkeypatch.setenv("ASGP_BUNDLE_PUBLIC_KEY", PUBLIC)
    assert call(api.base, "POST", "/api/v1/policies/endpoint-rule-bundle", body=good).status_code == 401
    assert call(api.base, "GET", "/api/v1/endpoint-rule-bundle", token=dev["token"]).status_code == 404

    bad = json.loads(json.dumps(good))
    bad["rules"]["deny_patterns"] = ["TAMPERED"]
    assert call(api.base, "POST", "/api/v1/policies/endpoint-rule-bundle", token=admin_token, body=bad).status_code == 400

    ok = call(api.base, "POST", "/api/v1/policies/endpoint-rule-bundle", token=admin_token, body=good)
    assert ok.status_code == 200 and ok.json()["serial"] == 1
    assert call(api.base, "POST", "/api/v1/policies/endpoint-rule-bundle", token=admin_token, body=good).status_code == 409

    summary = call(api.base, "GET", "/api/v1/policies/endpoint-rule-bundle", token=admin_token).json()
    assert summary["published"] is True and summary["rule_counts"]["deny_patterns"] == 1

    fetched = call(api.base, "GET", "/api/v1/endpoint-rule-bundle?have_serial=0", token=dev["token"]).json()
    assert fetched["status"] == "update" and fetched["bundle"]["serial"] == 1
    current = call(api.base, "GET", "/api/v1/endpoint-rule-bundle?have_serial=1", token=dev["token"]).json()
    assert current == {"status": "current", "serial": 1}

    cfg = config(tmp_path, bundle_public_key=PUBLIC, server_base_url=api.base, device_token=dev["token"])
    assert endpoint_bundle.refresh(cfg) == {"status": "installed", "serial": 1}
    assert endpoint_bundle.refresh(cfg) == {"status": "current", "serial": 1}
    out = json.loads(capture(cfg, "claude-code", pre({"command": "echo EVIL_CMD"})))
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny"

    # Wrong pinned key on the endpoint rejects what the control plane serves.
    wrong = dict(cfg, state_dir=str(tmp_path / "wrong"), bundle_public_key=signer.public_key_of(bytes([9]) * 32).hex())
    assert endpoint_bundle.refresh(wrong)["status"] == "rejected"
    assert not (tmp_path / "wrong" / "rule_bundle.json").exists()


# ---------- rollout state machine ----------

def _rule(rule_id, **extra):
    return {"rule_id": rule_id, "action": "block", "reason": "test rule", "exposure_risk_min": 50, **extra}


def _version(api, token, name, rules):
    call(api.base, "POST", "/api/v1/policies/versions", token=token,
         body={"policy_version": name, "rules": rules}).raise_for_status()


def _stage(api, token, version, rule_id, body):
    return call(api.base, "POST", f"/api/v1/policies/versions/{version}/rules/{rule_id}/stage", token=token, body=body)


def test_rollout_state_machine_gates_and_audit(api, admin_token):
    _version(api, admin_token, "rollout-v1", [_rule("r1", shadow_only=True),
                                              {"rule_id": "base", "action": "audit", "reason": "baseline"}])
    call(api.base, "POST", "/api/v1/policies/versions/rollout-v1/activate", token=admin_token, body={}).raise_for_status()

    status = call(api.base, "GET", "/api/v1/policies/rollout", token=admin_token).json()
    assert status["policy_version"] == "rollout-v1"
    assert {r["rule_id"]: r["stage"] for r in status["rules"]} == {"r1": "shadow", "base": "full"}

    scope = {"target_host_ids": ["host_a"], "reason": "ring-1 for host a"}
    assert _stage(api, admin_token, "rollout-v1", "r1", {"stage": "full", "reason": "skip the canary"}).status_code == 409
    assert _stage(api, admin_token, "rollout-v1", "r1", {"stage": "canary", "reason": "x"}).status_code == 400
    assert _stage(api, admin_token, "rollout-v1", "r1", {"stage": "bogus", "reason": "long enough"}).status_code == 400
    assert _stage(api, admin_token, "rollout-v1", "nope", {"stage": "canary", **scope}).status_code == 404
    assert _stage(api, admin_token, "rollout-v1", "r1", {"stage": "shadow", "reason": "same stage!"}).status_code == 409
    # Not enough shadow evidence yet -> refused without an explicit override reason.
    assert _stage(api, admin_token, "rollout-v1", "r1", {"stage": "canary", **scope}).status_code == 409
    assert _stage(api, admin_token, "rollout-v1", "r1", {"stage": "canary", "reason": "no scope given"}).status_code == 400

    # Generate real shadow observations through evaluate (10 needed).
    risk = call(api.base, "POST", "/api/v1/risk-assessments", token=admin_token,
                body={"exposure": {"privileged": True}}).json()
    for index in range(10):
        decision = call(api.base, "POST", "/api/v1/policies/evaluate", token=admin_token,
                        body={"assessment_id": risk["assessment_id"], "subject_kind": "asset",
                              "subject_id": f"a{index}", "host_id": "host_a", "product": "claude-code"}).json()
        assert "[SHADOW would=block]" in decision["reason"]
    promoted = _stage(api, admin_token, "rollout-v1", "r1", {"stage": "canary", **scope})
    assert promoted.status_code == 200, promoted.text
    body = promoted.json()
    assert body["from_stage"] == "shadow" and body["to_stage"] == "canary"
    assert body["shadow_observations"] == 10 and body["overridden"] is False and body["status"] == "draft"
    canary_version = body["policy_version"]

    # Draft only: the active version is untouched until activation.
    active = call(api.base, "GET", "/api/v1/policies/active", token=admin_token).json()["active"]
    assert active["policy_version"] == "rollout-v1"
    stages = {r["rule_id"]: r["stage"] for r in call(
        api.base, "GET", f"/api/v1/policies/rollout?policy_version={canary_version}", token=admin_token).json()["rules"]}
    assert stages["r1"] == "canary"

    to_full = _stage(api, admin_token, canary_version, "r1", {"stage": "full", "reason": "ring-1 clean for a week"})
    assert to_full.status_code == 200
    full_version = to_full.json()["policy_version"]
    demote = _stage(api, admin_token, full_version, "r1", {"stage": "shadow", "reason": "false positives reported"})
    assert demote.status_code == 200 and demote.json()["to_stage"] == "shadow"

    history = api_history(api, canary_version)
    assert history[-1]["action"] == "rollout_promote"
    detail = json.loads(history[-1]["detail"])
    assert detail["from_stage"] == "shadow" and detail["to_stage"] == "canary" and detail["shadow_observations"] == 10
    assert api_history(api, demote.json()["policy_version"])[-1]["action"] == "rollout_demote"


def test_rollout_override_is_recorded_when_evidence_is_thin(api, admin_token):
    _version(api, admin_token, "thin-v1", [_rule("r2", shadow_only=True),
                                           {"rule_id": "base", "action": "audit", "reason": "baseline"}])
    body = {"stage": "canary", "target_products": ["claude-code"], "reason": "single dev box canary",
            "override_reason": "only one dev machine available, no fleet traffic"}
    result = _stage(api, admin_token, "thin-v1", "r2", body)
    assert result.status_code == 200 and result.json()["overridden"] is True
    detail = json.loads(api_history(api, result.json()["policy_version"])[-1]["detail"])
    assert detail["override_reason"].startswith("only one dev machine")


def api_history(api, version):
    return api.module.governance_service.repo.history("policy_versions", version)
# ---------- one-time enrollment codes (15-min default TTL) ----------

def test_enrollment_code_issue_redeem_replay_revoke_and_expiry(api, admin_token):
    # Unauthenticated cannot issue or list
    assert call(api.base, "POST", "/api/devices/enrollment-codes", body={}).status_code == 401
    assert call(api.base, "GET", "/api/devices/enrollment-codes").status_code == 401

    # Issue code with default 900s TTL and pre-bound host_id
    issued = call(
        api.base,
        "POST",
        "/api/devices/enrollment-codes",
        token=admin_token,
        body={"label": "laptop-dev-01", "host_id": "host_laptop_01"},
    )
    assert issued.status_code == 201, issued.text
    info = issued.json()
    assert info["ttl_seconds"] == 900
    assert info["code"].startswith("asgp_enroll_")
    assert info["status"] == "active"

    # Plaintext code must NOT appear on disk or in list API
    disk_text = (api.module.DB_PATH.parent / "enrollment_codes.json").read_text(encoding="utf-8")
    assert info["code"] not in disk_text
    listed = call(api.base, "GET", "/api/devices/enrollment-codes", token=admin_token).json()["codes"]
    assert listed[0]["code_id"] == info["code_id"]
    assert "code" not in listed[0] and "code_hash" not in listed[0]

    # Pre-bound host_id mismatch rejected without consuming the code
    bad_host = call(
        api.base,
        "POST",
        "/api/devices/redeem",
        body={"code": info["code"], "host_id": "host_other"},
    )
    assert bad_host.status_code == 400

    # Valid redeem without console session yields working device token bound to host_laptop_01
    redeemed = call(api.base, "POST", "/api/devices/redeem", body={"code": info["code"]})
    assert redeemed.status_code == 201, redeemed.text
    dev = redeemed.json()
    assert dev["host_id"] == "host_laptop_01" and dev["label"] == "laptop-dev-01"
    # Verify returned device token actually authenticates a device route
    ev = call(
        api.base,
        "POST",
        "/api/v1/executions",
        token=dev["token"],
        body={
            "execution_id": "exec_enroll_1",
            "session_id": "sess_enroll_1",
            "product": "claude-code",
            "product_version": "2.1.152",
            "started_at": datetime.now(timezone.utc).isoformat(),
        },
    )
    assert ev.status_code == 200, ev.text

    # Replay of consumed code returns 409
    assert call(api.base, "POST", "/api/devices/redeem", body={"code": info["code"]}).status_code == 409
    # Revoking an already used code returns 409
    assert call(
        api.base, "DELETE", f"/api/devices/enrollment-codes/{info['code_id']}", token=admin_token
    ).status_code == 409

    # Revoked code returns 401 on redeem
    c2 = call(api.base, "POST", "/api/devices/enrollment-codes", token=admin_token, body={"ttl_seconds": 300}).json()
    rev = call(api.base, "DELETE", f"/api/devices/enrollment-codes/{c2['code_id']}", token=admin_token)
    assert rev.status_code == 200 and rev.json()["status"] == "revoked"
    assert call(
        api.base, "POST", "/api/devices/redeem", body={"code": c2["code"], "label": "late"}
    ).status_code == 401

    # Expired code returns 410
    past = datetime.now(timezone.utc) - timedelta(hours=1)
    expired = api.module.enrollment_code_service.issue({"label": "old"}, actor_id="admin", now=past)
    assert call(api.base, "POST", "/api/devices/redeem", body={"code": expired["code"]}).status_code == 410
    # Unknown code returns 401
    assert call(api.base, "POST", "/api/devices/redeem", body={"code": "asgp_enroll_unknown"}).status_code == 401
# ---------- endpoint config 0600 permission check & first-login password change ----------

def test_endpoint_config_permission_check_blocks_permissive_token_file(tmp_path, monkeypatch):
    import os
    from endpoint.config import load as load_cfg

    ep_dir = tmp_path / "ep"
    ep_dir.mkdir(mode=0o700)
    os.chmod(ep_dir, 0o700)
    cfg = ep_dir / "config.json"
    cfg.write_text(json.dumps({
        "server_base_url": "https://127.0.0.1:8443",
        "device_token": "tok_secret_12345",
        "state_dir": str(ep_dir),
    }), encoding="utf-8")
    os.chmod(cfg, 0o644)
    monkeypatch.setenv("ASGP_ENDPOINT_CONFIG", str(cfg))
    with pytest.raises(PermissionError, match="config_mode_too_permissive"):
        load_cfg()

    os.chmod(cfg, 0o600)
    loaded = load_cfg()
    assert loaded["_permission_issues"] == []


def test_first_login_must_change_password_blocks_other_apis_until_rotated(api, admin_token):
    created = call(
        api.base,
        "POST",
        "/api/users",
        token=admin_token,
        body={
            "username": "firstlogin_op",
            "password": "TempInitialPassword!1",
            "role": "operator",
            "must_change_password": True,
        },
    )
    assert created.status_code == 201, created.text
    uid = created.json()["user_id"]

    login = call(
        api.base,
        "POST",
        "/api/session",
        body={"username": "firstlogin_op", "password": "TempInitialPassword!1"},
    )
    assert login.status_code == 200
    tok = login.json()["token"]
    assert login.json()["must_change_password"] is True

    assert call(api.base, "GET", "/api/session", token=tok).json()["must_change_password"] is True
    blocked = call(api.base, "GET", "/api/v1/overview", token=tok)
    assert blocked.status_code == 403 and "password_change_required" in blocked.json()["error"]

    same = call(
        api.base,
        "POST",
        f"/api/users/{uid}/password",
        token=tok,
        body={"old_password": "TempInitialPassword!1", "new_password": "TempInitialPassword!1"},
    )
    assert same.status_code == 403

    ok = call(
        api.base,
        "POST",
        f"/api/users/{uid}/password",
        token=tok,
        body={"old_password": "TempInitialPassword!1", "new_password": "RotatedStrongPassword!2"},
    )
    assert ok.status_code == 200, ok.text
    assert call(api.base, "GET", "/api/session", token=tok).json()["must_change_password"] is False
    assert call(api.base, "GET", "/api/v1/overview", token=tok).status_code == 200
