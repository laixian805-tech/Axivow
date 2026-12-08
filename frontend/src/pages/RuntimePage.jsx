import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  message,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
} from 'antd';
import {
  AlertOutlined,
  EyeInvisibleOutlined,
  NodeIndexOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { ACTION_META, apiRequest, formatTime, relativeTime } from '../api';

export default function RuntimePage({ mode, user, refreshTick }) {
  const canGovern = ['admin', 'operator'].includes(user?.role);
  if (mode === 'shadow-dlp') return <ShadowDlpView refreshTick={refreshTick} />;
  if (mode === 'executions') return <ExecutionsView canGovern={canGovern} refreshTick={refreshTick} />;
  return <RuntimeAlertsView refreshTick={refreshTick} />;
}

/* ---------- 1. 运行时告警：Axivow 三分栏 + 4 步证据链 ---------- */
function RuntimeAlertsView({ refreshTick }) {
  const [alerts, setAlerts] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [decRes, appRes, riskRes, incRes] = await Promise.all([
        apiRequest('/api/v1/policy-decisions').catch(() => ({ items: [] })),
        apiRequest('/api/v1/approvals').catch(() => ({ approvals: [] })),
        apiRequest('/api/v1/risk-assessments').catch(() => ({ items: [] })),
        apiRequest('/api/v1/incidents').catch(() => ({ items: [] })),
      ]);
      const riskMap = new Map((riskRes.items || []).map((r) => [r.assessment_id, r]));

      const fromDecisions = (decRes.items || []).map((d) => {
        const ref = (d.evidence_refs || []).find((e) => e.kind === 'risk_assessment');
        const risk = ref ? riskMap.get(ref.uri) : null;
        const isShadow = String(d.reason || '').includes('[SHADOW would=');
        const peak = risk
          ? Math.max(risk.intrinsic_risk || 0, risk.runtime_risk || 0, risk.exposure_risk || 0)
          : null;
        return {
          id: `dec:${d.decision_id}`,
          kind: 'policy_decision',
          title: `${d.subject_kind} · ${d.subject_id}`,
          subtitle: `${d.policy_version} · ${d.reason}`,
          created_at: d.created_at,
          isBlock: d.action === 'block',
          isShadow,
          chipLeft: peak !== null ? `峰值风险 ${peak}` : '无风险分 / 不可判定',
          chipRight: isShadow ? '影子模式 · 未阻断' : `${ACTION_META[d.action]?.label || d.action}`,
          assessmentTitle: peak !== null ? `分维风险 · 峰值 ${peak}` : '不可判定',
          assessmentDesc: risk
            ? `固有风险 ${risk.intrinsic_risk} / 运行时 ${risk.runtime_risk} / 暴露面 ${risk.exposure_risk}（置信度 ${risk.confidence}）。`
            : '该裁决未关联多维风险分或不在研判范围内，保留为空。',
          decisionTitle: isShadow ? `观察模式 · SHADOW (${d.action})` : `策略动作 · ${d.action}`,
          decisionDesc: `版本 ${d.policy_version}；原因：${d.reason}`,
          outcomeTitle: isShadow
            ? '仅记录，未阻断'
            : d.action === 'block'
            ? d.enforcement_expected
              ? '预期阻断'
              : '裁决已生成（待端侧执行）'
            : d.action === 'confirm'
            ? '等待人工审批'
            : '已观察 / 放行',
          outcomeDesc: `enforcement_expected=${String(d.enforcement_expected)}；裁决有效期至 ${formatTime(d.expires_at)}。`,
          chain: [
            `主体 · ${d.subject_kind}:${d.subject_id}`,
            `证据输入 · ${ref ? ref.uri : '无关联评估'}`,
            `策略命中 · ${d.policy_version} (${d.action})`,
            `处置回执 · ${isShadow ? 'shadow audit' : d.enforcement_expected ? 'enforced' : 'control-plane decision'}`,
          ],
          raw: d,
        };
      });

      const fromApprovals = (appRes.approvals || []).map((a) => ({
        id: `app:${a.approval_id}`,
        kind: 'approval',
        title: `调用审批：${a.product} · ${a.tool_name}`,
        subtitle: `主机 ${a.host_id} · 会话 ${a.session_id} · 状态 ${a.state}`,
        created_at: a.requested_at,
        isBlock: a.state === 'denied' || a.state === 'expired',
        isShadow: false,
        chipLeft: `代理审批 · ${a.product}`,
        chipRight:
          a.state === 'denied'
            ? '拦截 · 已拒绝'
            : a.state === 'approved'
            ? '已批准放行'
            : a.state === 'expired'
            ? '超时 · Fail-Closed'
            : '等待审批',
        assessmentTitle: '端侧前置拦截触发',
        assessmentDesc: `工具 ${a.tool_name} 命中 ask_patterns，已绑定参数哈希 ${String(a.params_sha256 || '').slice(0, 16)}…（原文留在端点本地）。`,
        decisionTitle: `控制面审批 · ${a.state}`,
        decisionDesc: a.resolved_by
          ? `由操作员 ${a.resolved_by} 于 ${formatTime(a.resolved_at)} 裁决。`
          : `等待操作员处置（超时 ${formatTime(a.expires_at)} 自动 fail-closed）。`,
        outcomeTitle:
          a.state === 'denied' || a.state === 'expired'
            ? '已阻断'
            : a.state === 'approved'
            ? '允许执行'
            : '阻塞等待中',
        outcomeDesc: '端点同步等待回执，拒绝/超时/控制面不可达一律返回 deny。',
        chain: [
          `会话 · ${a.product} ${a.product_version} (${a.host_id})`,
          `工具调用 · ${a.tool_name} (${a.tool_call_id || 'no-call-id'})`,
          `审批请求 · ${a.approval_id}`,
          `最终回执 · ${a.state}`,
        ],
        raw: a,
      }));

      const fromIncidents = (incRes.items || []).map((inc) => ({
        id: `inc:${inc.incident_id}`,
        kind: 'incident',
        title: `安全事件工单：${inc.title}`,
        subtitle: `${inc.severity} · 状态 ${inc.status} · 负责人 ${inc.owner || '未指派'}`,
        created_at: inc.opened_at,
        isBlock: inc.severity === 'critical' || inc.severity === 'high',
        isShadow: false,
        chipLeft: `事件 · ${inc.severity}`,
        chipRight: `状态 · ${inc.status}`,
        assessmentTitle: `严重级别 · ${inc.severity}`,
        assessmentDesc: inc.summary || '安全事件工单摘要为空。',
        decisionTitle: `治理流转 · ${inc.status}`,
        decisionDesc: `工单 ID ${inc.incident_id}，负责人 ${inc.owner || '未指派'}。`,
        outcomeTitle: inc.status === 'closed' ? '复测通过已关闭' : '处置进行中',
        outcomeDesc: inc.closed_at ? `关闭时间 ${formatTime(inc.closed_at)}` : '尚未关闭。',
        chain: [
          `工单建单 · ${inc.incident_id}`,
          `事件摘要 · ${inc.title}`,
          `处置状态 · ${inc.status}`,
          `关闭核验 · ${inc.closed_at ? 'closed' : 'open'}`,
        ],
        raw: inc,
      }));

      const merged = [...fromApprovals, ...fromDecisions, ...fromIncidents].sort((a, b) =>
        String(b.created_at || '').localeCompare(String(a.created_at || ''))
      );
      setAlerts(merged);
      if (merged.length && !merged.some((x) => x.id === selectedId)) {
        setSelectedId(merged[0].id);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const current = alerts.find((a) => a.id === selectedId) || alerts[0] || null;

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <AlertOutlined />
          </div>
          <div>
            <h1 className="page-title">运行时告警与研判</h1>
            <p className="page-subtitle">运行时安全 / 运行时告警 · 先看研判、策略决定与实际结果，再沿 4 步证据链核查</p>
          </div>
        </div>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
          刷新队列
        </Button>
      </div>

      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">告警队列（{alerts.length}）</h3>
          <span className="mono" style={{ fontSize: 11.5, color: '#8a97ad' }}>
            来源：代理审批 + 策略裁决 + 安全工单
          </span>
        </div>

        {alerts.length === 0 ? (
          <Empty description="暂无运行时告警或裁决记录" />
        ) : (
          <>
            <div style={{ maxHeight: 280, overflowY: 'auto', marginBottom: 14 }}>
              {alerts.slice(0, 30).map((item) => (
                <div
                  key={item.id}
                  className={`alert-queue-item ${current?.id === item.id ? 'is-selected' : ''}`}
                  onClick={() => setSelectedId(item.id)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5, color: '#0a1733' }}>{item.title}</div>
                      <div style={{ fontSize: 12, color: '#5b6b84', marginTop: 2 }}>{item.subtitle}</div>
                    </div>
                    <Space size={6}>
                      <Tag>{item.chipLeft}</Tag>
                      <Tag color={item.isBlock ? 'error' : item.isShadow ? 'gold' : 'processing'}>
                        {item.chipRight}
                      </Tag>
                      <span style={{ fontSize: 11.5, color: '#8a97ad' }}>{relativeTime(item.created_at)}</span>
                    </Space>
                  </div>
                </div>
              ))}
            </div>

            {current && (
              <div style={{ border: '1px solid #dce3ee', borderRadius: 10, padding: 16, background: '#ffffff' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <Space>
                    <Tag color={current.isBlock ? 'error' : 'processing'}>{current.outcomeTitle}</Tag>
                    <strong>{current.title}</strong>
                  </Space>
                  <span className="mono" style={{ fontSize: 11.5, color: '#8a97ad' }}>
                    策略与回执 · {formatTime(current.created_at)}
                  </span>
                </div>

                {/* Exact Axivow 3-Column Split */}
                <div className="alert-three-col">
                  <div>
                    <div className="alert-col-label">研判与风险证据</div>
                    <div className="alert-col-value" style={{ color: current.isBlock ? '#c73a3a' : '#0a1733' }}>
                      {current.assessmentTitle}
                    </div>
                    <div className="alert-col-desc">{current.assessmentDesc}</div>
                  </div>
                  <div>
                    <div className="alert-col-label">策略决定</div>
                    <div className="alert-col-value">{current.decisionTitle}</div>
                    <div className="alert-col-desc">{current.decisionDesc}</div>
                  </div>
                  <div>
                    <div className="alert-col-label">实际结果</div>
                    <div className="alert-col-value" style={{ color: current.isBlock ? '#c73a3a' : '#0e7c7b' }}>
                      {current.outcomeTitle}
                    </div>
                    <div className="alert-col-desc">{current.outcomeDesc}</div>
                  </div>
                </div>

                {/* 4-Step Evidence Chain */}
                <div className="evidence-chain">
                  {current.chain.map((step, i) => (
                    <span key={i} className="chain-step">
                      <span className="chain-num">{i + 1}</span>
                      <span>{step}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        <div className="honesty-banner">
          <span className="honesty-pill">证据链原则</span>
          <span>
            告警先看研判、策略决定与实际结果；缺失的可观测字段保留为空，不把「未检查」当作通过。
          </span>
        </div>
      </div>
    </div>
  );
}

/* ---------- 2. 敏感数据与影子观测 (三态响应 + Shadow Summary) ---------- */
function ShadowDlpView({ refreshTick }) {
  const [summary, setSummary] = useState(null);
  const [bundle, setBundle] = useState(null);
  const [previewMode, setPreviewMode] = useState('observe');
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [s, b] = await Promise.all([
        apiRequest('/api/v1/policies/shadow-summary'),
        apiRequest('/api/v1/policies/endpoint-rule-bundle').catch(() => null),
      ]);
      setSummary(s);
      setBundle(b);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const modeDescriptions = {
    observe: {
      tag: '观察 Observe · 非阻断',
      color: 'warning',
      text: '只记录 shadow_would_block / would_redact 与规则 SHA-256 摘要，不阻断也不改写正常业务工具调用。适合新规则灰度前评估误报率。',
    },
    redact: {
      tag: '改写 Redact · 占位符替换',
      color: 'cyan',
      text: '将命中凭据替换为 [redacted:<rule_id>] 后通过 updatedInput 放行。注意：仅在 fail_mode=deny、非 Codex 且该版本通过 verified_rewrite 核验时生效，否则自动降级为 redact_unverified（不改写、不阻断）。',
    },
    block: {
      tag: '拦截 Block · 同步拒绝',
      color: 'error',
      text: '在 PreToolUse 同步返回 permissionDecision=deny，工具调用不执行，敏感参数与命令不会离开端点，决策与摘要写入审计。',
    },
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <EyeInvisibleOutlined />
          </div>
          <div>
            <h1 className="page-title">敏感数据与影子观测</h1>
            <p className="page-subtitle">运行时安全 / 敏感与影子 · 原始参数留在端点本地，仅上报脱敏摘要与规则哈希，支持灰度前零误伤验证</p>
          </div>
        </div>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
          刷新
        </Button>
      </div>

      {/* KPI Strip */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">已采集工具意图总量</div>
          <div className="kpi-value">{summary?.total_intents ?? 0}</div>
          <div className="kpi-sub">端侧脱敏上报（values_omitted=true）</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">端侧影子命中 / 改写命中</div>
          <div className="kpi-value">
            {summary?.endpoint_shadow_hits ?? 0} / {summary?.endpoint_redact_hits ?? 0}
          </div>
          <div className="kpi-sub">
            影子命中率 {((summary?.endpoint_shadow_rate || 0) * 100).toFixed(2)}%
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">控制面策略影子裁决</div>
          <div className="kpi-value">{summary?.policy_shadow_decisions ?? 0}</div>
          <div className="kpi-sub">
            签名规则包：{bundle?.published ? `#${bundle.serial}` : '未发布'}
          </div>
        </div>
      </div>

      {/* Axivow-style Three-State Segmented Explainer */}
      <div className="surface-card" style={{ marginBottom: 14 }}>
        <div className="surface-card-header">
          <h3 className="surface-card-title">端侧三态响应语义（Observe / Redact / Block）</h3>
          <Segmented
            value={previewMode}
            onChange={setPreviewMode}
            options={[
              { label: '观察 Observe', value: 'observe' },
              { label: '改写 Redact', value: 'redact' },
              { label: '拦截 Block', value: 'block' },
            ]}
          />
        </div>
        <div className="code-evidence" style={{ marginBottom: 10 }}>
          {previewMode === 'observe'
            ? '{"parameter_names":["command"],"values_omitted":true,"shadow_would_block":true,"shadow_matches":[{"rule_id":"shadow-pipe-sh","pattern_sha256":"dc86dcaf7ed3"}]}'
            : previewMode === 'redact'
            ? '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{"command":"echo [redacted:aws_key]"}}}'
            : '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"ASGP self-protection / deny_patterns"}}'}
        </div>
        <Alert
          type={previewMode === 'block' ? 'error' : previewMode === 'redact' ? 'info' : 'warning'}
          showIcon
          message={modeDescriptions[previewMode].tag}
          description={modeDescriptions[previewMode].text}
        />
      </div>

      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">端侧影子命中明细（{summary?.endpoint_items?.length ?? 0}）</h3>
        </div>
        <Table
          rowKey="intent_id"
          size="small"
          loading={loading}
          dataSource={summary?.endpoint_items || []}
          locale={{ emptyText: '当前尚未产生端侧影子命中（shadow_would_block）' }}
          columns={[
            { title: '产品', dataIndex: 'product', render: (v) => <Tag>{v}</Tag> },
            { title: '主机', dataIndex: 'host_id', render: (v) => <span className="mono">{v}</span> },
            { title: '工具', dataIndex: 'tool_name', render: (v) => <span className="mono">{v}</span> },
            { title: '实际动作', dataIndex: 'decision', render: (v) => <Tag>{v}</Tag> },
            {
              title: '命中影子规则（脱敏哈希）',
              dataIndex: 'shadow_matches',
              render: (arr) =>
                (arr || []).map((m, idx) => (
                  <Tag key={idx} color="gold" className="mono">
                    {m.rule_id}#{m.pattern_sha256}
                  </Tag>
                )),
            },
            { title: '时间', dataIndex: 'occurred_at', render: (v) => formatTime(v) },
          ]}
        />
      </div>
    </div>
  );
}

/* ---------- 3. 执行、归因图谱、数据外发与覆盖度 ---------- */
function ExecutionsView({ canGovern, refreshTick }) {
  const [executions, setExecutions] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [coverage, setCoverage] = useState(null);
  const [loading, setLoading] = useState(false);

  const loadList = async () => {
    setLoading(true);
    try {
      const [exRes, covRes] = await Promise.all([
        apiRequest('/api/v1/executions?limit=50'),
        apiRequest('/api/v1/coverage?window_hours=24').catch(() => null),
      ]);
      const list = exRes.executions || [];
      setExecutions(list);
      setCoverage(covRes);
      const nextId = selectedId && list.some((e) => e.execution_id === selectedId) ? selectedId : list[0]?.execution_id;
      if (nextId) {
        setSelectedId(nextId);
        await loadDetail(nextId);
      }
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (id) => {
    const [timeline, graph, flows, diff] = await Promise.all([
      apiRequest(`/api/v1/executions/${encodeURIComponent(id)}/timeline?limit=50`).catch(() => ({ entries: [] })),
      apiRequest(`/api/v1/executions/${encodeURIComponent(id)}/attribution-graph`).catch(() => ({ intents: [], edges: [], events: [] })),
      apiRequest(`/api/v1/executions/${encodeURIComponent(id)}/data-flows`).catch(() => ({ chains: [] })),
      apiRequest(`/api/v1/executions/${encodeURIComponent(id)}/effect-diff`).catch(() => ({ items: [] })),
    ]);
    setDetail({ timeline, graph, flows, diff });
  };

  useEffect(() => {
    loadList();
  }, [refreshTick]);

  const handleCorrelate = async () => {
    if (!selectedId) return;
    try {
      const res = await apiRequest(`/api/v1/executions/${encodeURIComponent(selectedId)}/correlate`, {
        method: 'POST',
        body: {},
      });
      message.success(`归因完成：生成 ${res.edges ?? res.created ?? 0} 条候选边`);
      await loadDetail(selectedId);
    } catch (e) {
      message.error(e.message);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <NodeIndexOutlined />
          </div>
          <div>
            <h1 className="page-title">执行会话、OS 归因与覆盖度</h1>
            <p className="page-subtitle">将 Hook 工具调用与 Linux Audit OS 事件按证据归属，无证据留空；独立跟踪数据外发链与副作用差分</p>
          </div>
        </div>
        <Space>
          <Select
            style={{ width: 380 }}
            value={selectedId}
            onChange={(val) => {
              setSelectedId(val);
              loadDetail(val);
            }}
            options={executions.map((e) => ({
              value: e.execution_id,
              label: `${e.product} ${e.product_version} · ${e.host_id} · ${e.intent_count ?? 0} 意图`,
            }))}
            placeholder="选择执行会话"
          />
          <Button type="primary" icon={<ThunderboltOutlined />} disabled={!canGovern || !selectedId} onClick={handleCorrelate}>
            执行归因
          </Button>
          <Button icon={<ReloadOutlined />} onClick={loadList} loading={loading}>
            刷新
          </Button>
        </Space>
      </div>

      <div className="surface-card" style={{ marginBottom: 14 }}>
        <Tabs
          items={[
            {
              key: 'graph',
              label: `归因边 (${detail?.graph?.edges?.length ?? 0})`,
              children: (
                <Table
                  size="small"
                  rowKey={(r) => `${r.intent_id}-${r.event_id}-${r.method}`}
                  dataSource={detail?.graph?.edges || []}
                  locale={{ emptyText: '该会话暂无归因边（无 OS 证据时按原则留空）' }}
                  columns={[
                    { title: '意图 ID', dataIndex: 'intent_id', render: (v) => <span className="mono">{v}</span> },
                    { title: 'OS 事件 ID', dataIndex: 'event_id', render: (v) => <span className="mono">{v}</span> },
                    { title: '归因方法', dataIndex: 'method', render: (v) => <Tag color="blue">{v}</Tag> },
                    { title: '置信度', dataIndex: 'confidence', render: (v) => <Tag color={v === 'high' ? 'success' : v === 'medium' ? 'warning' : 'default'}>{v}</Tag> },
                    { title: '分数', dataIndex: 'score', render: (v) => <span className="mono">{v}</span> },
                    { title: '首选', dataIndex: 'selected', render: (v) => (v ? <Tag color="success">selected</Tag> : '候选') },
                  ]}
                />
              ),
            },
            {
              key: 'timeline',
              label: `时间线 (${detail?.timeline?.entries?.length ?? 0})`,
              children: (
                <Table
                  size="small"
                  rowKey={(r, i) => `${r.entry_kind}-${r.entry_id || i}`}
                  dataSource={detail?.timeline?.entries || []}
                  columns={[
                    { title: '时间', dataIndex: 'occurred_at', render: (v) => formatTime(v) },
                    { title: '类型', dataIndex: 'entry_kind', render: (v) => <Tag>{v}</Tag> },
                    { title: '摘要', dataIndex: 'summary', render: (v, r) => v || r.tool_name || r.action || '—' },
                    { title: '来源谱系', dataIndex: 'source_kind', render: (v) => (v ? <Tag color="purple">{v}</Tag> : '—') },
                  ]}
                />
              ),
            },
            {
              key: 'flows',
              label: `数据外发链 (${detail?.flows?.chains?.length ?? 0})`,
              children: detail?.flows?.chains?.length ? (
                <div className="code-evidence">{JSON.stringify(detail.flows.chains, null, 2)}</div>
              ) : (
                <Empty description="该会话未检出敏感读→外部发送外发候选链" image={Empty.PRESENTED_IMAGE_SIMPLE} />
              ),
            },
            {
              key: 'diff',
              label: `OS 副作用差分 (${detail?.diff?.items?.length ?? 0})`,
              children: detail?.diff?.items?.length ? (
                <div className="code-evidence">{JSON.stringify(detail.diff.items, null, 2)}</div>
              ) : (
                <Empty description="暂无副作用差分告警项" image={Empty.PRESENTED_IMAGE_SIMPLE} />
              ),
            },
          ]}
        />
      </div>

      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">端云采集覆盖度对账（24h 窗口）</h3>
        </div>
        <Table
          size="small"
          rowKey="host_id"
          dataSource={coverage?.hosts || []}
          pagination={false}
          columns={[
            { title: '主机', dataIndex: 'host_id', render: (v) => <span className="mono">{v}</span> },
            { title: '对账次数', dataIndex: 'reports' },
            { title: '已送达', dataIndex: 'delivered' },
            { title: '永久失败 (dead)', dataIndex: 'dead' },
            { title: '容量/内核丢弃', dataIndex: 'dropped_records' },
            { title: '当前积压', dataIndex: 'backlog' },
            { title: '丢失率', dataIndex: 'loss_rate', render: (v) => `${((v || 0) * 100).toFixed(2)}%` },
            { title: '最近对账', dataIndex: 'last_report_at', render: (v) => formatTime(v) },
          ]}
        />
      </div>
    </div>
  );
}
