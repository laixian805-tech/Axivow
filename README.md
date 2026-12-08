# Axivow · 自托管 AI Agent 安全治理平台

> 仓库地址：[https://github.com/laixian805-tech/Axivow](https://github.com/laixian805-tech/Axivow)

> 面向 AI Agent CLI 的端-云协同安全治理平台：**发现 → 检测 → 防护 → 治理**四段闭环，核心原则是**用 OS 层证据建立 Agent 行为归属，没有证据就留空**（不按时间最近硬连）。
>
> *说明：本仓库为个人独立开发与验证的项目实现，不包含任何第三方公司代码或内部数据。架构按企业级形态设计，当前实测验证范围为单控制面 + 单测试端（见下表）。*

## 核心闭环与验证边界（设计目标 vs 已验证范围）

| 阶段 | 核心能力 | 设计目标 | 当前已验证范围 |
| --- | --- | --- | --- |
| **01 发现** | Agent / Skill / MCP / Hook 资产台账、发布方验签 | 多终端统一资产清单与能力矩阵 | 1 台测试端（2C2G），3 个产品（Claude Code / Codex / qwen-code） |
| **02 检测** | 静态规则 + AI 语义扫描、可复现报告标准化 | 多引擎并行、行级证据 | 标注攻击集 15/18 检出、0/7 误报（小样本）；多引擎单测覆盖 |
| **03 防护** | 同步 PreToolUse 拦截、Observe/Redact/Block 三态、端点自保护、Ed25519 离线签名规则包、OS 审计 + transcript 血缘归因 | 低误报阻断、覆盖度对账、不静默丢事件 | 单测 + 端侧实机冒烟 + N=40 离线原型对照套件（F1 1.0 vs 正则 DLP 0.13）；Redact `updatedInput` **尚未在真实产品实测** |
| **04 治理** | 分维度风险评估、策略版本与回滚、Shadow Deny、按主机/产品定向灰度、规则级 `shadow → canary → full` 发布状态机、一次性注册码（15 分钟 TTL）、准入审批与工单闭环 | 灰度收敛误报、全链路可审计 | 单机控制面 + API/单测全覆盖；**无百台以上多节点集群灰度实测**；PostgreSQL 已完成 29 表 / 295 列 DDL 对等校验 |

**明确不在范围**：AI Gateway 代理网关、隔离沙箱（runc/Kata）动态评测、企业 SSO / 多租户。

## 文档导航

- **[企业化设计说明（设计目标 vs 已验证范围）](docs/ENTERPRISE-DESIGN.md)** — 四段式架构、三态响应、端点自保护、Ed25519 规则包、一次性注册码、规则级灰度状态机与已知边界
- **[项目总览](docs/PROJECT-OVERVIEW.md)** — 核心思想、关键实测指标与答辩口径
- **[交接与运维手册](docs/HANDOFF.md)** — 拓扑、测试命令与实机排查说明
- **[P2 与企业化补强验收记录](docs/acceptance/2026-11-14-p2-lineage-push-and-benchmarks.md)** — 逐项验证数据、Wilson 95% 置信区间与测试基线

## 品牌与入口说明

- **产品品牌**：**Axivow**（开源、自托管 AI Agent 安全治理平台；为保证端侧采集器与 511 项自动化测试零中断，底层既有目录/服务名如 `asgp-control-plane`、`~/.asgp` 与代码内部常量保持兼容不变）。
- **页面路由**：`/` 及 `/#demo`、/#start、/#capabilities、/#architecture 为对外交互式产品展示页；点击「进入控制台」或访问 `/#overview`、/#runtime、/#policies 直达受鉴权保护的真实控制台。

## 前端控制台与构建

控制台已使用 **React 18 + Vite 5 + Ant Design 5** 重构（源码位于 `frontend/`，构建产物输出至 `web/`，由控制面直接托管于 `/` 与 `/web/*`）：

```bash
cd frontend && npm install && npm run build
```

如需单机 Docker Compose 编排（PostgreSQL 仅运行在 `internal` 隔离网络，不暴露宿主机端口），见 `docker-compose.yml` 与 `scripts/deploy-local.sh`（需宿主机已安装 Docker Engine + Compose v2）。

## 启动

需要 Python 3.12 或更高版本。平台服务使用 Python 标准库；各扫描器安装在独立虚拟环境中，避免依赖冲突。

```bash
git clone https://github.com/laixian805-tech/Axivow.git
cd Axivow
./scripts/setup-engines.sh
cp .env.example .env
# 在 .env 中填写密钥后启动
FUSION_BIND=127.0.0.1 PORT=8000 ./scripts/run-local.sh
```

当前受管控制面只监听 `127.0.0.1:8000`，通过有权限的 SSH 转发访问。扫描目标放入 `workspace/`，页面填写其相对路径。引擎源码路径由 `FUSION_UPSTREAM_ROOT` 和 `FUSION_AIG_SOURCE_ROOT` 指定。

## 模型 API

- StepFun 为 Axivow 主用供应商，模型服务配置由 `ASGP_MODEL_PROVIDER=stepfun` 选择。
- 讯飞星火作为候选，设置 `ASGP_MODEL_PROVIDER=xunfei` 前需验证对应 Chat Completions 端点和模型。
- 平台读取 `~/.codex/config.toml` 中 StepFun/讯飞的供应商 ID、接口地址、`wire_api` 和各自的 Authorization Bearer 头。`STEPFUN_API_KEY`、`XUNFEI_API_PASSWORD` 可分别覆盖 Codex 配置；配置头只在内存中读取，不回显或持久化。
- Codex 当前 provider profile 使用 Responses；A.I.G 扫描 CLI 使用 Chat Completions。平台为两种协议保留独立配置，不能把 Responses 地址直接交给 Chat Completions 客户端。
- 密钥只从本机 `.env`、Codex provider 配置头或进程环境读取，不保存到 SQLite、日志或命令行参数。Snyk 另需 `SNYK_TOKEN`。

### Provider Probe

`POST /api/providers/{id}/probe` 分别探测该供应商的两条传输 profile（Codex 的 Responses、扫描器的 Chat Completions），返回状态、延迟、协议、HTTP 状态、端点回显的模型和被接受的结构化/工具调用能力，不回传密钥。端点不可达、超时、凭据被拒、协议形状不符、模型不符、能力被拒都记为失败并落库。

- Probe 失败的 provider 不进入默认路由，主用和候选一样；候选还要求已经通过 Probe 才能被选中。
- 拒绝路由时不静默回落到主用，否则配置错误会被藏起来。
- Codex profile 的模型必须用 `STEPFUN_CODEX_MODEL` / `XUNFEI_CODEX_MODEL` 显式指定：Codex 顶层的 `model` 属于当前 `model_provider`，换一家供应商未必存在，拿它探测只会得到假的 404。
- 通过 Responses profile 不代表 Chat Completions profile 可用——两者 endpoint、协议和工具 schema 都不同，必须分别探测。

## 控制台认证

所有 `/api/*` 端点都要求控制台会话，未认证返回 401，权限不足返回 403；只有 `POST /api/session`（登录）和静态页面是公开的。不存在的 `/api` 路由同样要求认证，避免未认证请求用来探测端点是否存在。

- 首次启动时建立管理员账号。口令优先取 `FUSION_ADMIN_PASSWORD`，否则生成一次性随机口令并只打印一次——不使用任何默认口令。
- 口令用 PBKDF2-HMAC-SHA256（24 万次迭代）加盐哈希，会话令牌只存 SHA-256；明文都只在创建的那一刻返回。
- 浏览器通过 `HttpOnly; SameSite=Strict` Cookie 携带会话，API 调用可用 `Authorization: Bearer`。
- 角色三档：`viewer` 只读，`operator` 可扫描/探测/导入并复核原始报告，`admin` 额外管理用户、设备和保留策略并读取审计。停用账号会同时吊销其已发出的会话。
- 设备身份是另一套凭证：设备令牌只证明一台端点有资格上报，不代表控制台用户权限，审计用 `actor_kind` 保持这个区分。
- 每次请求写审计，只记 request ID、动作、结果和脱敏摘要，不记口令、令牌或密钥。

保留策略默认：扫描记录 90 天、原始报告 30 天、审计事件 365 天。清理时先解除 run 与 Finding 的链接，再把 originating run 已过期但仍在别处被引用的 Finding 置空，最后才删 run——Finding 按指纹去重、可被多次 run 复用，直接级联删除会牵连仍在保留期内的其它 run。

## 引擎边界

- SkillSpector 运行静态扫描并关闭 LLM 分析；OSV 查询可能访问网络。
- A.I.G Skill/MCP 扫描会把目标内容发送给当前选定的模型服务，必须由用户明确启动。
- Snyk Agent Scan 仅允许扫描 Skill 目录或 `SKILL.md`；需要 `SNYK_TOKEN`，不会扫描可启动 MCP 命令的配置。
- Cisco MCP Scanner 只运行静态工具清单模式，不连接远程服务或启动 stdio MCP 进程。
- A.I.G Agent Scan CLI 已安装，但 Axivow 暂不从页面启动动态 Agent 测试。
- ToolHive 是 MCP 运行时网关，不是扫描器；目前列为后续数据面候选。
- LLM Guard 上游已归档，不作为主动执行的防护依赖。

## 安全与许可

当前实例默认绑定 `127.0.0.1:8000`，控制台已要求登录鉴权、角色权限、请求审计和数据保留。改为 `FUSION_BIND=0.0.0.0` 暴露到网络前，还需补足审计保留的设备注册流程、HTTPS 终止和反向代理侧的速率限制；详见 [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) 的 P0 验收项。不要在 `workspace/` 放入敏感数据。

上游来源与许可见 [UPSTREAMS.md](UPSTREAMS.md) 和 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。若发行包直接包含 A.I.G 源码，须保留其 `LICENSE`、`NOTICE` 并满足署名要求。
