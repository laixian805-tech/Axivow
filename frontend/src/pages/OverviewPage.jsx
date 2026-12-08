import React, { useEffect, useState } from 'react';
import { Button, Empty, Skeleton, Space, Tag, Tooltip } from 'antd';
import {
  AlertOutlined,
  AppstoreOutlined,
  BellOutlined,
  DesktopOutlined,
  FileSearchOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import DonutChart from '../components/DonutChart';
import { apiRequest, relativeTime, SEVERITY_META } from '../api';

export default function OverviewPage({ onNavigate, refreshTick, sseConnected }) {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const [overview, summary, devices, scans, approvals, coverage, decisions, shadow] =
        await Promise.all([
          apiRequest('/api/v1/overview'),
          apiRequest('/api/summary'),
          apiRequest('/api/devices').catch(() => ({ devices: [] })),
          apiRequest('/api/scans?limit=6').catch(() => ({ scans: [] })),
          apiRequest('/api/v1/approvals').catch(() => ({ approvals: [] })),
          apiRequest('/api/v1/coverage?window_hours=24').catch(() => ({ hosts: [] })),
          apiRequest('/api/v1/policy-decisions').catch(() => ({ items: [] })),
          apiRequest('/api/v1/policies/shadow-summary').catch(() => null),
        ]);
      setData({ overview, summary, devices, scans, approvals, coverage, decisions, shadow });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  if (loading && !data) {
    return (
      <div className="surface-card">
        <Skeleton active paragraph={{ rows: 10 }} />
      </div>
    );
  }

  const ov = data?.overview || {};
  const sum = data?.summary || {};
  const devList = data?.devices?.devices || [];
  const scanList = data?.scans?.scans || [];
  const approvalList = data?.approvals?.approvals || [];
  const covHosts = data?.coverage?.hosts || [];
  const decList = data?.decisions?.items || [];
  const shadow = data?.shadow;

  const onlineDevices = devList.filter((d) => d.status === 'active').length;
  const disabledDevices = devList.filter((d) => d.status === 'disabled').length;
  const revokedDevices = devList.filter((d) => d.status === 'revoked').length;
  const onlinePct = devList.length ? Math.round((onlineDevices / devList.length) * 100) : 0;

  const sev = ov.findings_by_severity || {};
  const critCount = Number(sev.critical || 0);
  const highCount = Number(sev.high || 0);
  const medCount = Number(sev.medium || 0);
  const lowCount = Number(sev.low || 0);
  const highAndAbove = critCount + highCount;
  const sevMax = Math.max(critCount, highCount, medCount, lowCount, 1);

  const pendingApprovals = approvalList.filter((a) => a.state === 'pending').length;
  const openIncidents = Number(ov.incidents_open || 0);
  const totalDecisions = Object.values(ov.policy_decisions || {}).reduce((a, b) => a + Number(b || 0), 0);

  // Latest enforcement / runtime verdict for the signature #0d1b36 bar
  const latestDecision = decList[0];
  const latestApproval = approvalList[0];

  const kpis = [
    {
      key: 'endpoints',
      label: '终端',
      value: devList.length,
      sub: `在线 ${onlineDevices} · 停用/吊销 ${disabledDevices + revokedDevices}`,
      icon: <DesktopOutlined />,
      tone: 'tone-blue',
    },
    {
      key: 'assets',
      label: 'AI 资产',
      value: ov.assets ?? 0,
      sub: `准入记录 ${Object.values(ov.admissions || {}).reduce((a, b) => a + Number(b || 0), 0)} · 归因边 ${ov.attributed_edges ?? 0}`,
      icon: <AppstoreOutlined />,
      tone: 'tone-teal',
    },
    {
      key: 'scans',
      label: '高风险发现',
      value: highAndAbove,
      sub: `严重 ${critCount} · 高危 ${highCount} · 总计 ${sum.findings ?? 0}`,
      icon: <AlertOutlined />,
      tone: 'tone-red',
    },
    {
      key: 'executions',
      label: '运行会话',
      value: ov.executions ?? 0,
      sub: `OS 事件 ${(ov.runtime_events ?? 0).toLocaleString()} · 未归因留空`,
      icon: <ThunderboltOutlined />,
      tone: 'tone-violet',
    },
    {
      key: 'policies',
      label: '策略与扫描评估',
      value: (sum.scans ?? 0) + totalDecisions,
      sub: `扫描 ${sum.scans ?? 0} · 策略裁决 ${totalDecisions} · 影子命中 ${shadow?.endpoint_shadow_hits ?? 0}`,
      icon: <FileSearchOutlined />,
      tone: 'tone-amber',
    },
    {
      key: 'admissions',
      label: '待处理响应',
      value: pendingApprovals + openIncidents,
      sub: `待审批 ${pendingApprovals} · 未关闭工单 ${openIncidents}`,
      icon: <BellOutlined />,
      tone: 'tone-orange',
    },
  ];

  const riskRows = [
    { key: 'critical', label: '严重', count: critCount, color: '#e5484d' },
    { key: 'high', label: '高危', count: highCount, color: '#f29a38' },
    { key: 'medium', label: '中危', count: medCount, color: '#e8c547' },
    { key: 'low', label: '低危', count: lowCount, color: '#3d7bfd' },
  ];

  const evalData = ov.evaluation || null;

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <SafetyCertificateOutlined />
          </div>
          <div>
            <h1 className="page-title">安全概览</h1>
            <p className="page-subtitle">
              AI Agent 资产、风险与运行态势 · 自动刷新 60 秒 · 证据优先、无证据留空
            </p>
          </div>
        </div>
        <Space>
          <span className="header-pill">
            <span className={`live-dot ${sseConnected ? '' : 'warn'}`} />
            {sseConnected ? '实时同步 SSE' : '轮询模式'}
          </span>
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
            立即刷新
          </Button>
        </Space>
      </div>

      {/* 2 x 3 KPI Grid (Axivow exact layout) */}
      <div className="kpi-grid">
        {kpis.map((item) => (
          <div key={item.key} className="kpi-card" onClick={() => onNavigate(item.key)}>
            <div className="kpi-top">
              <span className={`kpi-icon ${item.tone}`}>{item.icon}</span>
              <span className="kpi-label">{item.label}</span>
            </div>
            <div className="kpi-value">{item.value}</div>
            <div className="kpi-sub">{item.sub}</div>
          </div>
        ))}
      </div>

      {/* Middle 2-Column Charts Row */}
      <div className="charts-row">
        <div className="surface-card">
          <div className="surface-card-header">
            <h3 className="surface-card-title">风险分布</h3>
            <Button type="link" size="small" onClick={() => onNavigate('scans')}>
              全部
            </Button>
          </div>
          <div className="donut-split">
            <DonutChart
              segments={riskRows.map((r) => ({ key: r.key, value: r.count, color: r.color }))}
              centerValue={String(highAndAbove)}
              centerLabel="高危及以上"
            />
            <div className="sev-bars">
              {riskRows.map((row) => (
                <div key={row.key} className="sev-bar-row">
                  <span style={{ color: '#5b6b84' }}>{row.label}</span>
                  <div className="sev-bar-track">
                    <div
                      className="sev-bar-fill"
                      style={{
                        width: `${Math.round((row.count / sevMax) * 100)}%`,
                        background: row.color,
                      }}
                    />
                  </div>
                  <span className="tabular mono" style={{ textAlign: 'right', color: '#0a1733' }}>
                    {row.count}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="surface-card">
          <div className="surface-card-header">
            <h3 className="surface-card-title">终端健康与采集覆盖度</h3>
            <Button type="link" size="small" onClick={() => onNavigate('endpoints')}>
              管理
            </Button>
          </div>
          <div className="donut-split">
            <DonutChart
              segments={[
                { key: 'online', value: onlineDevices, color: '#22b573' },
                { key: 'disabled', value: disabledDevices, color: '#f0a53a' },
                { key: 'revoked', value: revokedDevices, color: '#cbd5e3' },
              ]}
              centerValue={`${onlinePct}%`}
              centerLabel="在线率"
            />
            <div style={{ flex: 1, minWidth: 160 }}>
              {[
                { label: '活跃终端', count: onlineDevices, color: '#22b573' },
                { label: '已停用', count: disabledDevices, color: '#f0a53a' },
                { label: '已吊销', count: revokedDevices, color: '#cbd5e3' },
              ].map((st) => (
                <div
                  key={st.label}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 8,
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7, color: '#5b6b84' }}>
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: st.color,
                        display: 'inline-block',
                      }}
                    />
                    {st.label}
                  </span>
                  <span className="mono tabular" style={{ fontWeight: 600 }}>
                    {st.count}
                  </span>
                </div>
              ))}
              {covHosts.length > 0 && (
                <div
                  className="mono"
                  style={{
                    marginTop: 10,
                    paddingTop: 8,
                    borderTop: '1px dashed #e9eef5',
                    fontSize: 11,
                    color: '#5b6b84',
                  }}
                >
                  24h 对账：{covHosts[0].host_id} · 丢包率{' '}
                  {((covHosts[0].loss_rate || 0) * 100).toFixed(2)}% · 积压 {covHosts[0].backlog ?? 0}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Recent Scans / Findings Feed */}
      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">最近检测任务与发现</h3>
          <Button type="link" size="small" onClick={() => onNavigate('scans')}>
            全部
          </Button>
        </div>
        {scanList.length === 0 ? (
          <Empty description="暂无检测记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          scanList.map((scan) => {
            const sevKey =
              scan.finding_count >= 3 ? 'critical' : scan.finding_count > 0 ? 'high' : 'low';
            const meta = SEVERITY_META[sevKey];
            return (
              <div
                key={scan.scan_id}
                className="feed-row"
                onClick={() => onNavigate('scans', { scanId: scan.scan_id })}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <span
                    className="sev-pill"
                    style={{ background: meta.bg, color: meta.text, flexShrink: 0 }}
                  >
                    {scan.finding_count > 0 ? `${scan.finding_count} 项风险` : '零发现'}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, color: '#0a1733' }}>
                      {scan.target || scan.scan_id}
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: '#8a97ad' }}>
                      {scan.detector_id || scan.engine} · 状态 {scan.status}
                    </div>
                  </div>
                </div>
                <span style={{ fontSize: 12, color: '#8a97ad', whiteSpace: 'nowrap' }}>
                  {relativeTime(scan.finished_at || scan.started_at)}
                </span>
              </div>
            );
          })
        )}

        {evalData && (
          <div
            style={{
              marginTop: 12,
              paddingTop: 10,
              borderTop: '1px solid #e9eef5',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 12,
              color: '#5b6b84',
            }}
          >
            <span>
              <strong>评测快照（受控/离线原型集）</strong>：归因精度{' '}
              <span className="mono">{evalData.attribution?.precision ?? '—'}</span> / 召回{' '}
              <span className="mono">{evalData.attribution?.recall ?? '—'}</span>
            </span>
            <Tooltip title="数据来自平台实测评测记录，不代表线上真实企业流量分布">
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                仅受控验证范围 · 无真实集群流量
              </Tag>
            </Tooltip>
          </div>
        )}
      </div>

      {/* Signature Dark Runtime Verdict Bar (#0d1b36) */}
      <div className="verdict-bar" onClick={() => onNavigate('runtime-alerts')} style={{ cursor: 'pointer' }}>
        <div className="verdict-left">
          <span
            className={`live-dot ${
              latestDecision?.action === 'block' || latestApproval?.state === 'denied'
                ? 'danger'
                : ''
            }`}
          />
          <span className="verdict-status">
            运行时策略 ·{' '}
            {latestDecision
              ? `最新裁决 ${latestDecision.action.toUpperCase()}`
              : latestApproval
              ? `调用审批 ${latestApproval.state}`
              : '实时监控就绪'}
          </span>
          <span className="verdict-code">
            {latestDecision
              ? `${latestDecision.subject_kind}:${latestDecision.subject_id} — ${latestDecision.reason}`
              : latestApproval
              ? `${latestApproval.product} · ${latestApproval.tool_name} (${latestApproval.host_id})`
              : '等待下一条端点工具调用或策略裁决…'}
          </span>
        </div>
        <span className="verdict-meta">
          {latestDecision
            ? `${latestDecision.policy_version} · ${relativeTime(latestDecision.created_at)}`
            : `意图总量 ${shadow?.total_intents ?? 0}`}
        </span>
      </div>
    </div>
  );
}
