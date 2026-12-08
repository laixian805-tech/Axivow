import React, { useEffect, useState } from 'react';
import {
  Button,
  Collapse,
  Empty,
  Form,
  Input,
  message,
  Modal,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import {
  ApiOutlined,
  FileSearchOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { apiRequest, formatTime, SEVERITY_META } from '../api';

export default function ScanningPage({ mode, user, refreshTick, initialScanId }) {
  const canScan = ['admin', 'operator'].includes(user?.role);
  if (mode === 'engines') return <EnginesView canScan={canScan} refreshTick={refreshTick} />;
  return <ScansView canScan={canScan} refreshTick={refreshTick} initialScanId={initialScanId} />;
}

/* ---------- 1. Skill / MCP 检测 (Axivow 报告与行级证据视图) ---------- */
function ScansView({ canScan, refreshTick, initialScanId }) {
  const [scans, setScans] = useState([]);
  const [engines, setEngines] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [scanForm] = Form.useForm();
  const [importForm] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const [sRes, eRes] = await Promise.all([
        apiRequest('/api/scans?limit=50'),
        apiRequest('/api/engines').catch(() => ({ engines: [] })),
      ]);
      const list = sRes.scans || [];
      setScans(list);
      setEngines(eRes.engines || []);
      const pick = initialScanId || selected?.scan?.scan_id || list[0]?.scan_id;
      if (pick) await loadDetail(pick);
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (scanId) => {
    try {
      const res = await apiRequest(`/api/scans/${encodeURIComponent(scanId)}`);
      setSelected(res);
    } catch (e) {
      message.error(e.message);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick, initialScanId]);

  const handleRunScan = async (vals) => {
    setScanning(true);
    try {
      const res = await apiRequest('/api/scans', { method: 'POST', body: vals });
      message.success(`扫描已完成：${res.scan_id}`);
      scanForm.resetFields(['target']);
      await load();
      if (res.scan_id) await loadDetail(res.scan_id);
    } catch (e) {
      message.error(e.message);
    } finally {
      setScanning(false);
    }
  };

  const handleImport = async (vals) => {
    try {
      const report = JSON.parse(vals.report_json);
      const res = await apiRequest('/api/scans/import', {
        method: 'POST',
        body: { engine: vals.engine, target: vals.target, report },
      });
      setImportOpen(false);
      importForm.resetFields();
      message.success(`报告已导入：${res.scan_id}`);
      await load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const findings = selected?.findings || [];
  const critN = findings.filter((f) => String(f.severity || '').toLowerCase() === 'critical').length;
  const highN = findings.filter((f) => String(f.severity || '').toLowerCase() === 'high').length;

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <FileSearchOutlined />
          </div>
          <div>
            <h1 className="page-title">Skill / MCP 组件安全检测</h1>
            <p className="page-subtitle">安全检测 / Skill 检测 · 静态规则与 AI 语义分析并行，结论保留文件与行级证据</p>
          </div>
        </div>
        <Space>
          <Button icon={<UploadOutlined />} disabled={!canScan} onClick={() => setImportOpen(true)}>
            导入 SARIF / JSON
          </Button>
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
            刷新
          </Button>
        </Space>
      </div>

      {/* Quick Run Bar */}
      <div className="surface-card" style={{ marginBottom: 14 }}>
        <Form form={scanForm} layout="inline" onFinish={handleRunScan} style={{ rowGap: 10 }}>
          <Form.Item name="engine" rules={[{ required: true, message: '选择扫描引擎' }]} style={{ minWidth: 220 }}>
            <Select
              placeholder="选择检测引擎"
              options={engines
                .filter((e) => e.runnable)
                .map((e) => ({ value: e.id, label: `${e.id} (${e.version || 'local'})` }))}
            />
          </Form.Item>
          <Form.Item name="target" rules={[{ required: true, message: '输入 workspace 内相对路径' }]} style={{ flex: 1, minWidth: 260 }}>
            <Input placeholder="workspace/ 下的 Skill 或 MCP 目录相对路径" className="mono" />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" icon={<PlayCircleOutlined />} loading={scanning} disabled={!canScan}>
              发起检测
            </Button>
          </Form.Item>
        </Form>
      </div>

      {/* Axivow-style Scan Report Pane */}
      {selected?.scan && (
        <div className="surface-card" style={{ marginBottom: 14 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              padding: '12px 16px',
              background: '#f8fafd',
              border: '1px solid #e6ebf3',
              borderRadius: 10,
              marginBottom: 14,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span
                className="mono tabular"
                style={{ fontSize: 30, fontWeight: 700, color: findings.length > 0 ? '#d9454b' : '#0f9b85' }}
              >
                {findings.length}
              </span>
              <div>
                <Space>
                  <strong style={{ fontSize: 15 }}>{selected.scan.target}</strong>
                  {critN > 0 && <Tag color="error">严重 {critN}</Tag>}
                  {highN > 0 && <Tag color="warning">高危 {highN}</Tag>}
                </Space>
                <div className="mono" style={{ fontSize: 11.5, color: '#5b6b84', marginTop: 2 }}>
                  引擎 {selected.scan.detector_id || selected.scan.engine} · 状态 {selected.scan.status} · {formatTime(selected.scan.finished_at || selected.scan.started_at)}
                </div>
              </div>
            </div>
            <Tag color="blue" className="mono">{selected.scan.scan_id}</Tag>
          </div>

          {findings.length === 0 ? (
            <Empty description="本次静态/语义检测未报告风险发现" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          ) : (
            <Collapse
              defaultActiveKey={[0]}
              items={findings.map((f, idx) => {
                const meta = SEVERITY_META[String(f.severity || 'medium').toLowerCase()] || SEVERITY_META.medium;
                const loc = f.file_path ? `${f.file_path}${f.line ? `:${f.line}` : ''}` : f.location || '—';
                return {
                  key: idx,
                  label: (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 10 }}>
                      <Space>
                        <span className="sev-pill" style={{ background: meta.bg, color: meta.text }}>
                          {meta.label}
                        </span>
                        <strong>{f.title || f.rule_id || f.category || '未命名发现'}</strong>
                      </Space>
                      <span className="mono" style={{ fontSize: 11.5, color: '#5b6b84' }}>
                        {loc}
                      </span>
                    </div>
                  ),
                  children: (
                    <div>
                      {f.description && (
                        <div style={{ fontSize: 13, color: '#18294a', marginBottom: 10 }}>{f.description}</div>
                      )}
                      <div className="code-evidence">
                        {f.evidence || f.snippet || JSON.stringify(f, null, 2)}
                      </div>
                    </div>
                  ),
                };
              })}
            />
          )}

          {/* Explicit Axivow-style Honesty Guardrail */}
          <div className="honesty-banner">
            <span className="honesty-pill">未执行沙箱</span>
            <span>
              未进行隔离沙箱动态评测；结论保留原文行级证据，检测结果不等于安全证明，不把「未检查」当作通过。
            </span>
          </div>
        </div>
      )}

      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">历史检测任务（{scans.length}）</h3>
        </div>
        <Table
          rowKey="scan_id"
          size="small"
          loading={loading}
          dataSource={scans}
          onRow={(r) => ({ onClick: () => loadDetail(r.scan_id), style: { cursor: 'pointer' } })}
          columns={[
            { title: '目标', dataIndex: 'target', render: (v) => <span className="mono">{v}</span> },
            { title: '引擎', dataIndex: 'detector_id', render: (v, r) => <Tag>{v || r.engine}</Tag> },
            { title: '发现数', dataIndex: 'finding_count', render: (v) => <Tag color={v > 0 ? 'error' : 'success'}>{v}</Tag> },
            { title: '状态', dataIndex: 'status', render: (v) => <Tag color={v === 'completed' ? 'success' : 'processing'}>{v}</Tag> },
            { title: '完成时间', dataIndex: 'finished_at', render: (v, r) => formatTime(v || r.started_at) },
          ]}
        />
      </div>

      <Modal title="导入外部扫描报告（SARIF / JSON）" open={importOpen} onCancel={() => setImportOpen(false)} onOk={() => importForm.submit()}>
        <Form form={importForm} layout="vertical" onFinish={handleImport}>
          <Form.Item name="engine" label="引擎标识" rules={[{ required: true }]}>
            <Input placeholder="例如 snyk-agent-scan" />
          </Form.Item>
          <Form.Item name="target" label="目标名称" rules={[{ required: true }]}>
            <Input placeholder="skills/my-skill" />
          </Form.Item>
          <Form.Item name="report_json" label="报告 JSON" rules={[{ required: true }]}>
            <Input.TextArea rows={6} className="mono" placeholder='{"findings": [...]}' />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

/* ---------- 2. 引擎与模型供应商 Probe ---------- */
function EnginesView({ canScan, refreshTick }) {
  const [engines, setEngines] = useState([]);
  const [providers, setProviders] = useState([]);
  const [probing, setProbing] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [e, p] = await Promise.all([apiRequest('/api/engines'), apiRequest('/api/providers')]);
      setEngines(e.engines || []);
      setProviders(p.providers || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const handleProbe = async (id) => {
    setProbing(id);
    try {
      await apiRequest(`/api/providers/${encodeURIComponent(id)}/probe`, { method: 'POST', body: {} });
      message.success(`供应商 ${id} 双协议 Probe 完成`);
      load();
    } catch (e) {
      message.error(e.message);
    } finally {
      setProbing(null);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <ApiOutlined />
          </div>
          <div>
            <h1 className="page-title">检测引擎与模型供应商</h1>
            <p className="page-subtitle">各扫描器运行在独立虚拟环境并声明能力边界；模型供应商分别探测 Responses 与 Chat Completions 双通道</p>
          </div>
        </div>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
          刷新
        </Button>
      </div>

      <div className="surface-card" style={{ marginBottom: 14 }}>
        <div className="surface-card-header">
          <h3 className="surface-card-title">安全检测引擎（{engines.length}）</h3>
        </div>
        <Table
          rowKey="id"
          size="small"
          dataSource={engines}
          pagination={false}
          columns={[
            { title: '引擎', dataIndex: 'id', render: (v, r) => <span><strong>{v}</strong> <span className="mono" style={{ color: '#8a97ad' }}>{r.version || ''}</span></span> },
            { title: '状态', render: (_, r) => <Tag color={r.runnable ? 'success' : r.available ? 'warning' : 'default'}>{r.runnable ? '可执行' : r.available ? '仅安装' : '未就绪'}</Tag> },
            { title: '需要 LLM', dataIndex: 'llm_required', render: (v) => (v ? <Tag color="purple">需要</Tag> : <Tag>纯本地静态</Tag>) },
            { title: '用途', dataIndex: 'purpose' },
            { title: '能力边界', dataIndex: 'boundary', render: (v) => <span style={{ fontSize: 12, color: '#5b6b84' }}>{v}</span> },
          ]}
        />
      </div>

      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">模型供应商与双协议 Probe</h3>
        </div>
        <Table
          rowKey="id"
          size="small"
          dataSource={providers}
          pagination={false}
          columns={[
            { title: '供应商', dataIndex: 'name', render: (v, r) => <span><strong>{v}</strong> {r.selected && <Tag color="blue">主用</Tag>}</span> },
            { title: '可路由', dataIndex: 'routable', render: (v) => <Tag color={v ? 'success' : 'default'}>{v ? '已通过 Probe' : '不可路由'}</Tag> },
            { title: 'Codex Responses', render: (_, r) => <span className="mono">{r.codex_profile?.model || '—'}</span> },
            { title: 'Scanner Chat', render: (_, r) => <span className="mono">{r.scanner_profile?.model || '—'}</span> },
            {
              title: '操作',
              render: (_, r) => (
                <Button size="small" type="primary" ghost loading={probing === r.id} disabled={!canScan} onClick={() => handleProbe(r.id)}>
                  执行 Probe
                </Button>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}
