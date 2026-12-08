# Axivow 企业化设计说明（设计目标 vs 已验证范围）

> 仓库地址：[https://github.com/laixian805-tech/Axivow](https://github.com/laixian805-tech/Axivow)

> **品牌重命名兼容说明（2026-12-08）**：产品品牌、原创几何 Logo、产品展示页（`/` 与 `/#demo`）与 React + Ant Design 控制台已全面统一为 **Axivow**；底层既有目录 `~/.asgp`、systemd 单元 `asgp-control-plane` 与代码内部符号保持原名以维持 511 项回归零中断。
>
> 本文只描述**我们仓库里真实存在的代码与测试**。"设计目标"表示架构按企业形态预留了位置，
> "已验证范围"表示在哪个环境、用什么方式验证过。两栏不一致的地方就是已知差距，不做包装。

## 1. 四段式主线：发现 → 检测 → 防护 → 治理

| 阶段 | 解决的问题 | 主要代码 | 已验证范围 |
| --- | --- | --- | --- |
| 发现 | 端点上装了哪些 Skill / MCP / Hook / 模型地址 | `backend/services/asset_service.py`、`endpoint/probe_product.py`、`backend/adapters/detectors/mcp_config_guard.py` | 1 台测试机、3 个产品（claude-code / codex / qwen-code） |
| 检测 | 这些组件是否可信 | `backend/adapters/detectors/*`（静态规则 + AI 语义，可重放） | 标注攻击集 15/18 检出、0/7 误报（样本小，见 PROJECT-OVERVIEW） |
| 防护 | 工具调用执行前拦截、改写或只观测 | `endpoint/hook.py`、`endpoint/redaction.py`、`endpoint/selfprotect.py`、`endpoint/bundle.py` | 单测 + Host b 端点实机冒烟；改写（updatedInput）**未在真实产品上验证** |
| 治理 | 谁按什么规则处置、能否灰度与回滚 | `backend/services/policy_service.py`、`governance_service.py`、`approval_service.py` | 单机控制面；灰度机制有单测与 API 测试，**无多节点灰度实测** |

共同底座是"同一条证据链"：Hook 意图 + OS 审计事件 + transcript 血缘 → 归因（无证据则留空）→ 副作用差分 → 策略决定 → 工单。

## 2. 组件命名（面向企业的称呼 ↔ 仓库位置）

- **Endpoint Agent**：`endpoint/`（Hook 采集、auditd 采集、本地策略执行、有界持久队列 `outbox.py`、覆盖度对账 `coverage.py`）
- **Control Plane**：`backend/`（API、策略引擎、证据与归因、治理闭环）
- **Storage**：SQLite（默认）与 PostgreSQL DDL 对等（`backend/storage/postgres_adapter.py`，29 表 / 295 列校验）
- **Console**：`web/`（概览、资产、运行时、策略与灰度、审计）
- **明确不在范围**：AI Gateway、沙箱动态评测、SSO / 多租户

## 3. 三态响应：Observe / Redact / Block

| 模式 | 行为 | 配置 | 备注 |
| --- | --- | --- | --- |
| Observe | 只记录 `would_block` / `would_redact` | `fail_mode=observe`，`shadow_deny_patterns`，`redact_mode=observe` | 摘要中不含原始值与正则文本 |
| Redact | 把命中值替换为 `[redacted:<rule_id>]` 后放行 | `redact_rules` + `redact_mode=redact` + `verified_rewrite[product]=<version>` | 仅当 `fail_mode=deny`、产品不是 codex、该版本在 `verified_rewrite` 中、且未被 deny 时才改写；否则记为 `redact_unverified`（不改写、不阻断） |
| Block | `permissionDecision=deny` | `deny_patterns` / 控制面策略 | 既有能力 |

边界：`updatedInput` 的真实产品行为依赖各产品版本，**当前只有单测，没有在真实 Claude Code / Qwen Code 上验证**，所以默认走"只记录"。长度超过 65536 的字符串不做正则改写（无法为回溯成本设上限），属于已知覆盖缺口。

## 4. 端点自保护

`endpoint/selfprotect.py`：命令文本同时含受保护标记（`/.asgp`、`asgp-audit-collector`、`asgp-endpoint-flush`、audit 规则文件）与破坏性动词（rm / mv / chmod / kill / `systemctl stop` / `sed -i` / 重定向写入等），或写入类工具的目标路径落在标记内，则：

- `fail_mode=deny`：拒绝，原因 `Axivow self-protection: ...`
- 观测模式：不拦截，在摘要里记 `shadow_would_block` + `rule_id=asgp-self-protect`
- `self_protect=false` 可关闭

读取类命令（cat / ls / grep）不触发。这是**确定性启发式**，不是内核级防篡改：具备 root 的攻击者可以绕过，需要配合 systemd 单元加固与 auditd 对账。

## 5. 签名规则包（Ed25519，离线签发）

流程：`scripts/sign_rule_bundle.py` 离线签发 → `POST /api/v1/policies/endpoint-rule-bundle` 发布（GOVERN 权限）→ 端点 `endpoint/flush.py` 周期拉取 `GET /api/v1/endpoint-rule-bundle?have_serial=N` → `endpoint/bundle.py` 用固定公钥验签后落盘 → Hook 每次调用验签并合并。

设计取舍：

- 私钥不进控制面也不进端点；控制面只存公钥（`ASGP_BUNDLE_PUBLIC_KEY`），与资产发布方验签一致。
- 规则包只能**追加** `deny_patterns / ask_patterns / shadow_deny_patterns / redact_rules / redact_mode`，不能删除或放宽本地配置。
- `serial` 单调递增，控制面与端点都拒绝回退；`expires_at` 到期失效。
- 验签失败：`bundle_required=true` 时抛错并按 `fail_mode` fail-closed；否则忽略该包，沿用本地配置（不接受未验签内容）。
- 纯标准库 Ed25519 验签，单次约 5 ms（Host a 实测），不新增第三方依赖。

边界：当前是**单发布者、单密钥**，没有密钥轮换与吊销列表；规则包存放在控制面数据目录的文件里，不在数据库中。

## 6. 一次性端点注册码（默认 15 分钟 TTL）

`backend/services/enrollment_code_service.py` 提供端点快速接入凭据：

- `POST /api/devices/enrollment-codes`（`MANAGE_USERS`）：签发一次性注册码（默认 `ttl_seconds=900`，范围 `60..3600`），可选预绑定 `label` / `host_id`；明文仅在签发时返回一次，磁盘仅存 SHA-256 哈希（文件权限 `0600`）。
- `POST /api/devices/redeem`（公开接口，由注册码本身鉴权）：常量时间比对哈希、检查过期（410）与已消费（409）后单次换取设备令牌，若预绑定 `host_id`/`label` 与请求冲突则拒绝且不消耗注册码。
- `GET /api/devices/enrollment-codes` 与 `DELETE /api/devices/enrollment-codes/{code_id}`：查看状态（不回传明文或哈希）与吊销未消费注册码。

边界：注册码落盘于控制面数据目录 `enrollment_codes.json`（与规则包一致，不修改 SQLite/PostgreSQL Schema v12）；不提供可复用安装密钥自动轮换。

## 7. 灰度发布状态机（规则级）

阶段由规则字段推导：`shadow_only=true` → shadow；有 `target_host_ids/target_products` → canary；否则 full。

- `POST /api/v1/policies/versions/{version}/rules/{rule_id}/stage`：`{stage, reason, target_host_ids?, target_products?, override_reason?}`
- 只能逐档前进（shadow → canary → full），降级可一步到位；不允许跳档。
- shadow → canary：该规则至少积累 10 条影子裁决（`MIN_SHADOW_OBSERVATIONS`），不足需带 `override_reason`（≥10 字符），理由写入迁移记录（`rollout_promote` / `rollout_demote`）。
- 不原地修改：生成新的 draft 版本，激活与回滚沿用既有原子激活 / `rollback`。
- `GET /api/v1/policies/rollout`：规则阶段与影子观测数；`GET /api/v1/policies/shadow-summary`：端侧影子命中、改写命中（`endpoint_redact_hits`）与策略影子裁决。
- 控制台"风险评估与策略配置"页新增"规则发布阶段与影子观测"表。

边界：我们只有 1 台控制面 + 1 台端点，**没有按百分比分批下发的真实 fleet 实测**；这里验证的是机制（作用域过滤、门槛、审计、回滚），不是大规模下的误报收敛效果。

## 8. 与 Axivow 公开信息的对照（仅官网文字）

| 方向 | 对方公开做法 | 我们的对应 |
| --- | --- | --- |
| 叙事 | 发现/检测/防护/治理 + 同一条证据链 | 第 1 节 |
| 未检查≠通过 | 沙箱未执行标注、覆盖缺口 | 归因无证据留空、`coverage_reports` 对账 |
| 三态响应 | 观察 / 改写 / 拦截 | 第 3 节（改写未在真实产品验证） |
| 端点自保护 | 阻止改动自身目录 | 第 4 节 |
| 签名下发 | 规则/Gateway bundle 签名 | 第 5 节（离线 Ed25519） |
| 队列满不静默 | 淘汰并计数 | `outbox.py` 的 `drops` 表 + 覆盖度对账（已有） |
| 端点注册 | 15 分钟一次性注册码 / 可轮换安装密钥 | 第 6 节（15 分钟一次性注册码 + 预绑定 host_id） |
| 灰度 | 官网未提及 | 第 7 节（我们的差异点，范围有限） |
| 不做 | AI Gateway / 沙箱 / SSO | 明确不在范围 |

## 9. 运维安全加固与单机自托管编排

- **首次登录强制改密**：`AuthService` 支持 `ASGP_FORCE_FIRST_LOGIN_PASSWORD_CHANGE=1`（引导管理员）与创建用户时的 `must_change_password=true`；未改密会话仅允许访问 `/api/session` 与自身改密接口，其余 `/api/*` 均返回 `403 password_change_required`。
- **端点配置文件 `0600` 权限自检**：`endpoint/config.py`（`check_permissions`）在加载携带 `device_token` 或开启 `strict_file_permissions` 的配置时，强制校验 `config.json`、`state_dir` 与 `rule_bundle.json` 不得对 group/other 开放（`mode & 0o077 != 0` 抛 `PermissionError`，在 `fail_mode=deny` 下 fail-closed）。
- **Docker Compose 单机交付件**：仓库提供 `Dockerfile`、`docker-compose.yml`、`deploy/nginx-compose.conf`、`scripts/deploy-local.sh`，PostgreSQL 仅运行在 Compose `internal` 网络内、不映射宿主机端口；*注：当前开发机未安装 Docker Engine，交付件已完成语法与结构审查，待目标 Docker 宿主机实测拉起。*

## 10. 架构演进路线（明确区分「当前实现」与「下一阶段演进」）

1. **跨事件上下文 Prompt Injection 研判**：当前运行时热路径坚持零模型延迟（确定性规则 + 静态扫描 + OS 副作用差分 + 数据外发链），避免将 50–300 ms 在线语义推理塞入 `PreToolUse` 阻塞正常开发；后续若引入跨事件上下文注入模型，计划采用**异步旁路研判 + 告警三分栏复核**，高置信度再联动规则包下发。
2. **控制面 ↔ 端点双向 gRPC 通道**：当前单机/小规模拓扑采用 `HTTPS + SSE + 周期 flush/规则包拉取`（零第三方端侧依赖）；面向千台以上终端集群时，演进方向为 mTLS / Bearer 双向 gRPC 流（事件批量流式上报 + 规则包增量推送 + 远端指令）配合 PostgreSQL 分区表与独立 Worker 池。
