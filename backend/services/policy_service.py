"""策略版本管理：版本创建、原子激活与按活跃版本确定性求值。

evaluate 记录实际生效的 policy_version；没有活跃版本时拒绝求值，不静默
回退到写死的版本号。激活是原子操作：旧版本停用与新版本生效同一事务。
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import json
from domain import PolicyAction, PolicyDecision, PolicyRuleSet, PolicyStatus
from domain.governance import PolicyRule
from domain.evidence import EvidenceRef
from services.ingestion_service import IngestError, reject_secrets
from storage.governance_repositories import GovernanceRepository

NOW = lambda: datetime.now(timezone.utc)
MAX_RULES = 32
DECISION_TTL = timedelta(minutes=10)
ROLLOUT_STAGES = ("shadow", "canary", "full")
# 影子阶段至少要积累这么多条规则级观测才允许进入灰度；样本不够时必须写明越过理由。
MIN_SHADOW_OBSERVATIONS = 10
MIN_OVERRIDE_REASON = 10
PROMOTE_FIELDS = {"stage", "reason", "target_host_ids", "target_products", "override_reason", "new_version"}


def _like_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class PolicyService:
    def __init__(self, storage, repo: GovernanceRepository):
        self.storage = storage
        self.repo = repo

    def create(self, body, actor_id: str) -> PolicyRuleSet:
        reject_secrets(body)
        if set(body) - {"policy_version", "rules"}:
            raise IngestError("invalid_policy_version_input")
        version = body.get("policy_version")
        if not isinstance(version, str) or not (0 < len(version) <= 80):
            raise IngestError("invalid_policy_version")
        rules = body.get("rules")
        if not isinstance(rules, list) or not (1 <= len(rules) <= MAX_RULES):
            raise IngestError("invalid_policy_rules")
        if len({rule.get("rule_id") for rule in rules}) != len(rules):
            raise IngestError("duplicate_rule_id")
        model = PolicyRuleSet.model_validate({
            "policy_version": version, "rules": rules, "status": PolicyStatus.DRAFT,
            "created_by": actor_id, "created_at": NOW(),
        })
        self.repo.create(model)
        return model

    def get(self, policy_version: str) -> PolicyRuleSet | None:
        return self.repo.get(PolicyRuleSet, policy_version)

    def list(self) -> list[PolicyRuleSet]:
        return self.repo.list(PolicyRuleSet)

    def active(self) -> PolicyRuleSet | None:
        with self.storage.connection() as c:
            row = c.execute("SELECT * FROM policy_versions WHERE status='active'").fetchone()
        return self.repo.decode(PolicyRuleSet, row)

    def activate(self, policy_version: str, actor_id: str) -> PolicyRuleSet:
        model = self.get(policy_version)
        if not model:
            raise IngestError("unknown_policy_version", 404)
        if model.status is PolicyStatus.RETIRED:
            raise IngestError("retired_policy_version_cannot_activate", 409)
        if model.status is PolicyStatus.ACTIVE:
            return model
        stamp = NOW().isoformat()
        with self.storage._lock, self.storage.connection() as c:
            current = c.execute("SELECT policy_version FROM policy_versions WHERE status='active'").fetchone()
            if current and current["policy_version"] != policy_version:
                c.execute("UPDATE policy_versions SET status='retired', retired_at=? WHERE policy_version=?",
                          (stamp, current["policy_version"]))
                self.repo.record_transition(c, "policy_versions", current["policy_version"],
                                            "active", "retired", actor_id, "activate_other")
            c.execute("UPDATE policy_versions SET status='active', activated_at=? WHERE policy_version=?",
                      (stamp, policy_version))
            self.repo.record_transition(c, "policy_versions", policy_version,
                                        model.status.value, "active", actor_id, "activate")
        return self.get(policy_version)

    def rollback(self, policy_version: str, actor_id: str, reason: str | None) -> PolicyRuleSet:
        """回滚到某个历史版本（含 retired）。

        ``activate`` 只允许 draft → active，是"启用新版本"的语义；把 retired
        版本也放进去会让"废弃"失去意义。但线上误激活一个激进版本时必须有退路，
        所以单开一条：允许 retired → active，代价是**必须写清回滚原因**，并在
        迁移记录里用 ``rollback`` 与普通 ``activate`` 区分开，事后能查到是谁、
        为什么退回去。
        """
        model = self.get(policy_version)
        if not model:
            raise IngestError("unknown_policy_version", 404)
        if not isinstance(reason, str) or not reason.strip():
            raise IngestError("rollback_reason_required", 400)
        if model.status is PolicyStatus.ACTIVE:
            # 已经是活跃版本：幂等返回，不重复写迁移记录。
            return model
        stamp = NOW().isoformat()
        with self.storage._lock, self.storage.connection() as c:
            current = c.execute("SELECT policy_version FROM policy_versions WHERE status='active'").fetchone()
            if current and current["policy_version"] != policy_version:
                c.execute("UPDATE policy_versions SET status='retired', retired_at=? WHERE policy_version=?",
                          (stamp, current["policy_version"]))
                self.repo.record_transition(c, "policy_versions", current["policy_version"],
                                            "active", "retired", actor_id, "rollback_other")
            # retired_at 必须清掉，否则会出现 active 且 retired_at 非空的矛盾状态。
            c.execute("UPDATE policy_versions SET status='active', activated_at=?, retired_at=NULL"
                      " WHERE policy_version=?", (stamp, policy_version))
            self.repo.record_transition(c, "policy_versions", policy_version,
                                        model.status.value, "active", actor_id, "rollback",
                                        {"reason": reason.strip()})
        return self.get(policy_version)

    @staticmethod
    def rule_stage(rule: PolicyRule) -> str:
        """规则所处的发布阶段由字段推导，不另存状态，避免与规则本身不一致。"""
        if rule.shadow_only:
            return "shadow"
        if rule.target_host_ids or rule.target_products:
            return "canary"
        return "full"

    def _shadow_observations(self, rule_id: str) -> int:
        with self.storage.connection() as c:
            return c.execute(
                "SELECT COUNT(*) FROM policy_decisions WHERE reason LIKE ? ESCAPE '\\'",
                (_like_escape(rule_id) + " [SHADOW would=%",),
            ).fetchone()[0]

    def rollout_status(self, policy_version: str | None = None) -> dict:
        """列出某个策略版本里每条规则的发布阶段与影子观测数。"""
        model = self.get(policy_version) if policy_version else self.active()
        if model is None:
            raise IngestError("unknown_policy_version", 404)
        return {
            "policy_version": model.policy_version,
            "status": model.status.value,
            "min_shadow_observations": MIN_SHADOW_OBSERVATIONS,
            "rules": [
                {
                    "rule_id": rule.rule_id,
                    "action": rule.action.value,
                    "stage": self.rule_stage(rule),
                    "target_host_ids": rule.target_host_ids,
                    "target_products": rule.target_products,
                    "shadow_observations": self._shadow_observations(rule.rule_id),
                }
                for rule in model.rules
            ],
        }

    def promote_rule(self, policy_version: str, rule_id: str, body: object, actor_id: str) -> dict:
        """规则级发布阶段迁移：shadow → canary → full，降级可一步到位。

        不原地改规则：基于原版本生成一个新的 draft 版本，激活与回滚仍走既有的
        原子激活 / rollback 流程。晋级一次只能前进一档；shadow → canary 需要足够的
        影子观测，样本不足必须带 override_reason，且该理由写入迁移记录。
        """
        if not isinstance(body, dict) or set(body) - PROMOTE_FIELDS:
            raise IngestError("invalid_stage_input")
        stage = body.get("stage")
        if stage not in ROLLOUT_STAGES:
            raise IngestError("invalid_stage")
        reason = body.get("reason")
        if not isinstance(reason, str) or len(reason.strip()) < 8:
            raise IngestError("stage_reason_required")
        model = self.get(policy_version)
        if model is None:
            raise IngestError("unknown_policy_version", 404)
        rule = next((r for r in model.rules if r.rule_id == rule_id), None)
        if rule is None:
            raise IngestError("unknown_rule", 404)
        current = self.rule_stage(rule)
        if stage == current:
            raise IngestError("already_at_stage", 409)
        order = {name: index for index, name in enumerate(ROLLOUT_STAGES)}
        if order[stage] > order[current] + 1:
            raise IngestError("stage_skip_not_allowed", 409)
        changes: dict = {}
        hosts, products = body.get("target_host_ids"), body.get("target_products")
        observations = self._shadow_observations(rule_id)
        override = body.get("override_reason")
        overridden = False
        if stage == "canary":
            if not (hosts or products or rule.target_host_ids or rule.target_products):
                raise IngestError("canary_scope_required")
            changes = {"shadow_only": False}
            if hosts is not None:
                changes["target_host_ids"] = hosts
            if products is not None:
                changes["target_products"] = products
            if current == "shadow" and observations < MIN_SHADOW_OBSERVATIONS:
                if not isinstance(override, str) or len(override.strip()) < MIN_OVERRIDE_REASON:
                    raise IngestError("insufficient_shadow_observations", 409)
                overridden = True
        elif stage == "full":
            changes = {"shadow_only": False, "target_host_ids": None, "target_products": None}
        else:
            changes = {"shadow_only": True}
            if hosts is not None:
                changes["target_host_ids"] = hosts
            if products is not None:
                changes["target_products"] = products
        updated = PolicyRule.model_validate({**rule.model_dump(mode="json"), **changes})
        new_version = body.get("new_version") or (
            f"{policy_version}-{rule_id}-{stage}"[:72] + "-" + uuid.uuid4().hex[:6])
        if not isinstance(new_version, str) or not (0 < len(new_version) <= 80):
            raise IngestError("invalid_policy_version")
        if self.get(new_version) is not None:
            raise IngestError("policy_version_exists", 409)
        rules = [updated if r.rule_id == rule_id else r for r in model.rules]
        draft = PolicyRuleSet.model_validate({
            "policy_version": new_version, "rules": [r.model_dump(mode="json") for r in rules],
            "status": PolicyStatus.DRAFT, "created_by": actor_id, "created_at": NOW(),
        })
        self.repo.create(draft)
        detail = {"from_version": policy_version, "rule_id": rule_id, "from_stage": current,
                  "to_stage": stage, "reason": reason.strip(), "shadow_observations": observations}
        if overridden:
            detail["override_reason"] = override.strip()
        with self.storage._lock, self.storage.connection() as c:
            self.repo.record_transition(c, "policy_versions", new_version, "draft", "draft", actor_id,
                                        "rollout_promote" if order[stage] > order[current] else "rollout_demote",
                                        detail)
        return {"policy_version": new_version, "rule_id": rule_id, "from_stage": current, "to_stage": stage,
                "shadow_observations": observations, "overridden": overridden, "status": "draft",
                "next_step": "activate this draft to take effect; rollback restores the previous version"}

    def _count_redact_hits(self) -> int:
        with self.storage.connection() as c:
            return c.execute("SELECT COUNT(*) FROM intents WHERE params_summary LIKE ?",
                             ('%"redact_matches":%',)).fetchone()[0]

    def evaluate(
        self,
        assessment,
        subject_kind: str,
        subject_id: str,
        *,
        host_id: str | None = None,
        product: str | None = None,
    ) -> PolicyDecision:
        version = self.active()
        if version is None:
            raise IngestError("no_active_policy", 500)
        peak = max(assessment.intrinsic_risk, assessment.runtime_risk, assessment.exposure_risk)
        floors = {
            "intrinsic_risk_min": assessment.intrinsic_risk,
            "runtime_risk_min": assessment.runtime_risk,
            "exposure_risk_min": assessment.exposure_risk,
        }
        matched = next(
            (rule for rule in version.rules if self._matches(rule, floors, peak, host_id=host_id, product=product)),
            None,
        )
        if matched is None:
            raise IngestError("policy_rule_set_has_no_match", 500)
        effective_action = PolicyAction.AUDIT if matched.shadow_only else matched.action
        reason = (
            f"{matched.rule_id} [SHADOW would={matched.action.value}]: {matched.reason}"
            if matched.shadow_only
            else f"{matched.rule_id}: {matched.reason}"
        )
        return PolicyDecision(
            decision_id="decision_" + uuid.uuid4().hex,
            action=effective_action,
            policy_version=version.policy_version,
            subject_kind=subject_kind,
            subject_id=subject_id,
            reason=reason,
            evidence_refs=[EvidenceRef(kind="risk_assessment", uri=assessment.assessment_id),
                           EvidenceRef(kind="policy_version", uri=version.policy_version)],
            enforcement_expected=False,
            created_at=NOW(),
            expires_at=NOW() + DECISION_TTL,
        )

    def shadow_summary(self) -> dict:
        """汇总服务端策略影子裁决与端侧 shadow_deny_patterns 命中分布，用于灰度前误报评估。"""
        with self.storage.connection() as c:
            total_intents = c.execute("SELECT COUNT(*) FROM intents").fetchone()[0]
            shadow_rows = c.execute(
                "SELECT i.intent_id, i.execution_id, i.tool_name, i.decision, i.params_summary,"
                " e.host_id, e.product, i.occurred_at"
                " FROM intents i JOIN executions e ON e.execution_id = i.execution_id"
                " WHERE i.params_summary LIKE ?"
                " ORDER BY i.occurred_at DESC LIMIT 100",
                ('%"shadow_would_block": true%',),
            ).fetchall()
            policy_shadows = [
                dict(r)
                for r in c.execute(
                    "SELECT decision_id, policy_version, subject_kind, subject_id, reason, created_at"
                    " FROM policy_decisions WHERE reason LIKE '%[SHADOW would=%'"
                    " ORDER BY created_at DESC LIMIT 100"
                ).fetchall()
            ]
        by_product: dict[str, int] = {}
        items = []
        for row in shadow_rows:
            d = dict(row)
            by_product[d["product"]] = by_product.get(d["product"], 0) + 1
            try:
                parsed = json.loads(d.pop("params_summary") or "{}")
            except ValueError:
                parsed = {}
            d["shadow_matches"] = parsed.get("shadow_matches", [])
            items.append(d)
        return {
            "total_intents": total_intents,
            "endpoint_shadow_hits": len(items),
            "endpoint_shadow_rate": round(len(items) / total_intents, 6) if total_intents else 0.0,
            "by_product": by_product,
            "endpoint_items": items,
            "endpoint_redact_hits": self._count_redact_hits(),
            "policy_shadow_decisions": len(policy_shadows),
            "policy_shadow_items": policy_shadows,
        }

    @staticmethod
    def _matches(rule, floors: dict, peak: float, *, host_id: str | None = None, product: str | None = None) -> bool:
        if rule.target_host_ids is not None and (host_id is None or host_id not in rule.target_host_ids):
            return False
        if rule.target_products is not None and (product is None or product not in rule.target_products):
            return False
        if any(value < getattr(rule, key) for key, value in floors.items() if getattr(rule, key) is not None):
            return False
        if rule.any_dimension_above is not None and peak <= rule.any_dimension_above:
            return False
        if rule.peak_at_most is not None and peak > rule.peak_at_most:
            return False
        return True


def seed_default(storage) -> None:
    """没有策略版本时播种内置默认版本，保证 evaluate 始终有生效规则。"""
    from domain import default_rule_set

    service = PolicyService(storage, GovernanceRepository(storage))
    if service.active() is None:
        service.repo.create(default_rule_set())
