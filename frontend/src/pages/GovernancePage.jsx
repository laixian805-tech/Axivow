import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Form,
  Input,
  message,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import {
  AuditOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SafetyOutlined,
  SlidersOutlined,
} from '@ant-design/icons';
import { ACTION_META, apiRequest, formatTime, STAGE_META } from '../api';

const DEFAULT_RULES_TEMPLATE = JSON.stringify(
  [
    { rule_id: 'block-critical-intrinsic', action: 'block', reason: 'intrinsic risk >= 90', intrinsic_risk_min: 90, shadow_only: true },
    { rule_id: 'canary-exposed', action: 'confirm', reason: 'exposure >= 80 on canary host', exposure_risk_min: 80, target_host_ids: ['host_lab'] },
    { rule_id: 'audit-observed', action: 'audit', reason: 'any risk dimension observed', any_dimension_above: 0 },
    { rule_id: 'allow-clean', action: 'allow', reason: 'no risk dimension observed', peak_at_most: 0 },
  ],
  null,
  2
);

export default function GovernancePage({ mode, user, refreshTick }) {
  const canGovern = ['admin', 'operator'].includes(user?.role);
  if (mode === 'admissions') return <AdmissionsApprovalsView canGovern={canGovern} refreshTick={refreshTick} />;
  if (mode === 'incidents') return <IncidentsView canGovern={canGovern} refreshTick={refreshTick} />;
  return <PoliciesRolloutView canGovern={canGovern} refreshTick={refreshTick} />;
}

/* ---------- 1. 策略版本、规则级灰度状态机与签名规则包 ---------- */
function PoliciesRolloutView({ canGovern, refreshTick }) {
  const [versions, setVersions] = useState([]);
  const [rollout, setRollout] = useState(null);
  const [shadow, setShadow] = useState(null);
  const [bundle, setBundle] = useState(null);
  const [assessments, setAssessments] = useState([]);
  const [loading, setLoading] = useState(false);

  const [stageModal, setStageModal] = useState(null); // { version, rule, targetStage }
  const [needOverride, setNeedOverride] = useState(false);
  const [rollbackModal, setRollbackModal] = useState(null);
  const [draftModal, setDraftModal] = useState(false);
  const [bundleModal, setBundleModal] = useState(false);
  const [evalDrawer, setEvalDrawer] = useState(false);

  const [stageForm] = Form.useForm();
  const [rollbackForm] = Form.useForm();
  const [draftForm] = Form.useForm();
  const [bundleForm] = Form.useForm();
  const [riskForm] = Form.useForm();
  const [evalForm] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const [v, r, s, b, a] = await Promise.all([
        apiRequest('/api/v1/policies/versions'),
        apiRequest('/api/v1/policies/rollout').catch(() => null),
        apiRequest('/api/v1/policies/shadow-summary').catch(() => null),
        apiRequest('/api/v1/policies/endpoint-rule-bundle').catch(() => null),
        apiRequest('/api/v1/risk-assessments').catch(() => ({ items: [] })),
      ]);
      setVersions(v.items || []);
      setRollout(r);
      setShadow(s);
      setBundle(b);
      setAssessments(a.items || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const openStage = (rule, targetStage) => {
    setNeedOverride(false);
    stageForm.resetFields();
    stageForm.setFieldsValue({
      target_host_ids: (rule.target_host_ids || []).join(', '),
      target_products: (rule.target_products || []).join(', '),
    });
    setStageModal({ version: rollout.policy_version, rule, targetStage });
  };

  const handleStageSubmit = async (vals) => {
    const split = (s) =>
      String(s || '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    const body = { stage: stageModal.targetStage, reason: vals.reason };
    if (stageModal.targetStage === 'canary') {
      const hosts = split(vals.target_host_ids);
      const products = split(vals.target_products);
      if (hosts.length) body.target_host_ids = hosts;
      if (products.length) body.target_products = products;
    }
    if (vals.override_reason) body.override_reason = vals.override_reason;
    try {
      const res = await apiRequest(
        `/api/v1/policies/versions/${encodeURIComponent(stageModal.version)}/rules/${encodeURIComponent(stageModal.rule.rule_id)}/stage`,
        { method: 'POST', body }
      );
      message.success(`已生成新草稿版本 ${res.policy_version}，请在下方版本台账激活生效`);
      setStageModal(null);
      load();
    } catch (e) {
      if (/insufficient_shadow_observations/.test(e.message)) {
        setNeedOverride(true);
        message.warning('当前规则影子观测不足 10 条，若需强行进入灰度请填写越过理由（写入审计）');
      } else {
        message.error(e.message);
      }
    }
  };

  const handleActivate = async (version) => {
    try {
      await apiRequest(`/api/v1/policies/versions/${encodeURIComponent(version)}/activate`, {
        method: 'POST',
        body: {},
      });
      message.success(`策略版本 ${version} 已原子激活`);
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleRollback = async (vals) => {
    try {
      await apiRequest(`/api/v1/policies/versions/${encodeURIComponent(rollbackModal)}/rollback`, {
        method: 'POST',
        body: { reason: vals.reason },
      });
      message.success(`已回滚至 ${rollbackModal}`);
      setRollbackModal(null);
      rollbackForm.resetFields();
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleCreateDraft = async (vals) => {
    try {
      const rules = JSON.parse(vals.rules_json);
      await apiRequest('/api/v1/policies/versions', {
        method: 'POST',
        body: { policy_version: vals.policy_version, rules },
      });
      message.success(`草稿版本 ${vals.policy_version} 已创建`);
      setDraftModal(false);
      draftForm.resetFields();
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handlePublishBundle = async (vals) => {
    try {
      const parsed = JSON.parse(vals.bundle_json);
      const res = await apiRequest('/api/v1/policies/endpoint-rule-bundle', { method: 'POST', body: parsed });
      message.success(`Ed25519 签名规则包 #${res.serial} 已发布`);
      setBundleModal(false);
      bundleForm.resetFields();
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleCreateRisk = async (vals) => {
    try {
      const res = await apiRequest('/api/v1/risk-assessments', {
        method: 'POST',
        body: {
          ...(vals.asset_id ? { asset_id: vals.asset_id } : {}),
          exposure: {
            privileged: Boolean(vals.privileged),
            network: Boolean(vals.network),
            untrusted: Boolean(vals.untrusted),
          },
        },
      });
      message.success(`风险评估已生成：${res.assessment_id}`);
      evalForm.setFieldsValue({ assessment_id: res.assessment_id });
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleEvaluate = async (vals) => {
    try {
      const body = {
        assessment_id: vals.assessment_id,
        subject_kind: vals.subject_kind,
        subject_id: vals.subject_id,
      };
      if (vals.host_id) body.host_id = vals.host_id;
      if (vals.product) body.product = vals.product;
      const res = await apiRequest('/api/v1/policies/evaluate', { method: 'POST', body });
      message.success(`求值完成：${res.action}（${res.reason}）`);
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const NEXT_STAGE = { shadow: 'canary', canary: 'full' };
  const PREV_STAGE = { full: 'canary', canary: 'shadow' };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <SafetyOutlined />
          </div>
          <div>
            <h1 className="page-title">安全策略、灰度发布与规则签名</h1>
            <p className="page-subtitle">安全防护 / 策略与灰度 · 规则级 shadow → canary → full 渐进式发布，支持原子激活与带原因一键回滚</p>
          </div>
        </div>
        <Space wrap>
          <Button icon={<SlidersOutlined />} disabled={!canGovern} onClick={() => setEvalDrawer(true)}>
            风险评估与模拟求值
          </Button>
          <Button icon={<KeyOutlined />} disabled={!canGovern} onClick={() => setBundleModal(true)}>
            发布签名规则包
          </Button>
          <Button type="primary" icon={<PlusOutlined />} disabled={!canGovern} onClick={() => { draftForm.setFieldsValue({ rules_json: DEFAULT_RULES_TEMPLATE }); setDraftModal(true); }}>
            新建策略草稿
          </Button>
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
            刷新
          </Button>
        </Space>
      </div>

      {/* Rollout State Machine Card */}
      <div className="surface-card" style={{ marginBottom: 14 }}>
        <div className="surface-card-header">
          <div>
            <h3 className="surface-card-title">
              活跃版本规则发布阶段（{rollout?.policy_version || '—'}）
            </h3>
            <div className="mono" style={{ fontSize: 11.5, color: '#5b6b84', marginTop: 3 }}>
              端侧影子命中 {shadow?.endpoint_shadow_hits ?? 0}/{shadow?.total_intents ?? 0} · 端侧改写命中 {shadow?.endpoint_redact_hits ?? 0} · 策略影子裁决 {shadow?.policy_shadow_decisions ?? 0} · Ed25519 规则包 {bundle?.published ? `#${bundle.serial}` : '未发布'}
            </div>
          </div>
          <Tag color="blue">影子晋级门槛 ≥ {rollout?.min_shadow_observations ?? 10} 次观测</Tag>
        </div>

        <Table
          rowKey="rule_id"
          size="small"
          loading={loading}
          dataSource={rollout?.rules || []}
          pagination={false}
          columns={[
            { title: '规则 ID', dataIndex: 'rule_id', render: (v) => <span className="mono" style={{ fontWeight: 600 }}>{v}</span> },
            { title: '动作', dataIndex: 'action', render: (v) => <Tag color={ACTION_META[v]?.color}>{ACTION_META[v]?.label || v}</Tag> },
            { title: '当前阶段', dataIndex: 'stage', render: (v) => <Tag color={STAGE_META[v]?.color}>{STAGE_META[v]?.label || v}</Tag> },
            {
              title: '生效范围',
              render: (_, r) => {
                const scopes = [...(r.target_host_ids || []), ...(r.target_products || [])];
                return scopes.length ? scopes.map((s) => <Tag key={s} className="mono">{s}</Tag>) : <Tag>全部终端</Tag>;
              },
            },
            { title: '影子观测数', dataIndex: 'shadow_observations', render: (v) => <span className="mono tabular">{v}</span> },
            {
              title: '灰度流转',
              render: (_, r) => (
                <Space size="small">
                  {NEXT_STAGE[r.stage] && (
                    <Button size="small" type="primary" ghost disabled={!canGovern} onClick={() => openStage(r, NEXT_STAGE[r.stage])}>
                      晋级→{STAGE_META[NEXT_STAGE[r.stage]].label}
                    </Button>
                  )}
                  {PREV_STAGE[r.stage] && (
                    <Button size="small" disabled={!canGovern} onClick={() => openStage(r, PREV_STAGE[r.stage])}>
                      降级→{STAGE_META[PREV_STAGE[r.stage]].label}
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </div>

      {/* Policy Version Ledger */}
      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">策略版本台账与原子回滚（{versions.length}）</h3>
        </div>
        <Table
          rowKey="policy_version"
          size="small"
          dataSource={versions}
          pagination={{ pageSize: 8 }}
          columns={[
            { title: '版本号', dataIndex: 'policy_version', render: (v) => <span className="mono" style={{ fontWeight: 600 }}>{v}</span> },
            {
              title: '状态',
              dataIndex: 'status',
              render: (v) => <Tag color={v === 'active' ? 'success' : v === 'draft' ? 'processing' : 'default'}>{v}</Tag>,
            },
            { title: '规则数', render: (_, r) => r.rules?.length ?? 0 },
            { title: '创建者', dataIndex: 'created_by' },
            { title: '创建时间', dataIndex: 'created_at', render: (v) => formatTime(v) },
            { title: '激活时间', dataIndex: 'activated_at', render: (v) => formatTime(v) },
            {
              title: '操作',
              render: (_, r) =>
                r.status === 'active' ? (
                  <Tag color="success">生效中</Tag>
                ) : r.status === 'draft' ? (
                  <Popconfirm title={`原子激活 ${r.policy_version}？旧活跃版本将同时退役。`} onConfirm={() => handleActivate(r.policy_version)}>
                    <Button size="small" type="primary" disabled={!canGovern}>
                      原子激活
                    </Button>
                  </Popconfirm>
                ) : (
                  <Button size="small" icon={<RollbackOutlined />} disabled={!canGovern} onClick={() => setRollbackModal(r.policy_version)}>
                    带原因回滚
                  </Button>
                ),
            },
          ]}
        />
      </div>

      {/* Stage Promote/Demote Modal */}
      <Modal
        title={`规则发布流转：${stageModal?.rule?.rule_id || ''} → ${STAGE_META[stageModal?.targetStage]?.label || ''}`}
        open={Boolean(stageModal)}
        onCancel={() => setStageModal(null)}
        onOk={() => stageForm.submit()}
        okText="生成新草稿版本"
      >
        <Form form={stageForm} layout="vertical" onFinish={handleStageSubmit}>
          <Form.Item name="reason" label="变更理由（至少 8 字符，写入治理审计）" rules={[{ required: true, min: 8 }]}>
            <Input placeholder="例如：已在实验机观察 24 小时零误报，进入定向灰度" />
          </Form.Item>
          {stageModal?.targetStage === 'canary' && (
            <>
              <Form.Item name="target_host_ids" label="灰度主机 ID（逗号分隔，与产品至少填一项）">
                <Input placeholder="host_canary_01, host_dev_02" className="mono" />
              </Form.Item>
              <Form.Item name="target_products" label="灰度产品（逗号分隔，可选）">
                <Input placeholder="claude-code, qwen-code" className="mono" />
              </Form.Item>
            </>
          )}
          {needOverride && (
            <Form.Item
              name="override_reason"
              label="样本不足越过理由（至少 10 字符，强制记入迁移审计）"
              rules={[{ required: true, min: 10 }]}
            >
              <Input.TextArea rows={2} placeholder="说明为何在影子观测不足 10 条时越过门槛" />
            </Form.Item>
          )}
        </Form>
      </Modal>

      {/* Rollback Modal */}
      <Modal
        title={`回滚至历史版本 ${rollbackModal || ''}`}
        open={Boolean(rollbackModal)}
        onCancel={() => setRollbackModal(null)}
        onOk={() => rollbackForm.submit()}
        okText="确认回滚"
        okButtonProps={{ danger: true }}
      >
        <Form form={rollbackForm} layout="vertical" onFinish={handleRollback}>
          <Form.Item name="reason" label="回滚原因（必填，写入迁移记录）" rules={[{ required: true }]}>
            <Input.TextArea rows={2} placeholder="例如：灰度版本触发误报，立即退回基线策略" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Create Draft Modal */}
      <Modal title="新建策略草稿版本" width={640} open={draftModal} onCancel={() => setDraftModal(false)} onOk={() => draftForm.submit()}>
        <Form form={draftForm} layout="vertical" onFinish={handleCreateDraft}>
          <Form.Item name="policy_version" label="版本号" rules={[{ required: true }]}>
            <Input placeholder="policy-canary-v2" className="mono" />
          </Form.Item>
          <Form.Item name="rules_json" label="规则数组 JSON（按顺序首条命中生效）" rules={[{ required: true }]}>
            <Input.TextArea rows={10} className="mono" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Publish Signed Bundle Modal */}
      <Modal title="发布离线签名的 Ed25519 端点规则包" width={640} open={bundleModal} onCancel={() => setBundleModal(false)} onOk={() => bundleForm.submit()}>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="控制面不持有私钥：请使用 scripts/sign_rule_bundle.py 离线签发，并将公钥配入环境变量 ASGP_BUNDLE_PUBLIC_KEY。"
        />
        <Form form={bundleForm} layout="vertical" onFinish={handlePublishBundle}>
          <Form.Item name="bundle_json" label="已签名规则包 JSON" rules={[{ required: true }]}>
            <Input.TextArea rows={8} className="mono" placeholder='{"bundle_id":"bundle-1","serial":1,...,"signature":"..."}' />
          </Form.Item>
        </Form>
      </Modal>

      {/* Risk & Evaluate Drawer */}
      <Drawer title="创建风险评估与定向灰度模拟求值" width={500} open={evalDrawer} onClose={() => setEvalDrawer(false)}>
        <Form form={riskForm} layout="vertical" onFinish={handleCreateRisk}>
          <Form.Item name="asset_id" label="关联资产 ID（可选）">
            <Input placeholder="asset_..." className="mono" />
          </Form.Item>
          <Space style={{ marginBottom: 12 }}>
            <Form.Item name="privileged" valuePropName="checked" noStyle><Checkbox>特权上下文</Checkbox></Form.Item>
            <Form.Item name="network" valuePropName="checked" noStyle><Checkbox>可访问网络</Checkbox></Form.Item>
            <Form.Item name="untrusted" valuePropName="checked" noStyle><Checkbox>来源不可信</Checkbox></Form.Item>
          </Space>
          <div><Button type="primary" htmlType="submit">生成风险评估</Button></div>
        </Form>

        <div style={{ borderTop: '1px solid #e9eef5', margin: '18px 0' }} />

        <Form form={evalForm} layout="vertical" onFinish={handleEvaluate} initialValues={{ subject_kind: 'asset_instance' }}>
          <Form.Item name="assessment_id" label="评估记录" rules={[{ required: true }]}>
            <Select
              options={assessments.map((a) => ({
                value: a.assessment_id,
                label: `${a.assessment_id} (固有${a.intrinsic_risk}/运行${a.runtime_risk}/暴露${a.exposure_risk})`,
              }))}
            />
          </Form.Item>
          <Form.Item name="subject_kind" label="主体类型" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="subject_id" label="主体 ID" rules={[{ required: true }]}>
            <Input placeholder="inst_01" className="mono" />
          </Form.Item>
          <Form.Item name="host_id" label="目标主机 ID（验证定向灰度作用域）">
            <Input placeholder="host_canary_01" className="mono" />
          </Form.Item>
          <Form.Item name="product" label="目标产品（验证按产品灰度）">
            <Select allowClear options={['claude-code', 'codex', 'qwen-code'].map((v) => ({ value: v, label: v }))} />
          </Form.Item>
          <Button type="primary" htmlType="submit">执行策略求值</Button>
        </Form>
      </Drawer>
    </div>
  );
}

/* ---------- 2. 准入事务与实时调用审批 ---------- */
function AdmissionsApprovalsView({ canGovern, refreshTick }) {
  const [approvals, setApprovals] = useState([]);
  const [admissions, setAdmissions] = useState([]);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [ap, ad] = await Promise.all([
        apiRequest('/api/v1/approvals').catch(() => ({ approvals: [] })),
        apiRequest('/api/v1/admissions').catch(() => ({ items: [] })),
      ]);
      setApprovals(ap.approvals || []);
      setAdmissions(ad.items || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const resolveApproval = async (id, decision) => {
    try {
      await apiRequest(`/api/v1/approvals/${encodeURIComponent(id)}`, {
        method: 'POST',
        body: { decision, reason: `console_${decision}` },
      });
      message.success(`审批已处置：${decision}`);
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const transitionAdmission = async (id, action) => {
    try {
      await apiRequest(`/api/v1/admissions/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: {} });
      message.success(`准入动作 ${action} 已执行`);
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <CheckCircleOutlined />
          </div>
          <div>
            <h1 className="page-title">调用审批与组件准入事务</h1>
            <p className="page-subtitle">安全防护 / 准入与审批 · Codex / Claude 代理审批绑定参数哈希，超时自动 fail-closed</p>
          </div>
        </div>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
          刷新
        </Button>
      </div>

      <div className="surface-card" style={{ marginBottom: 14 }}>
        <div className="surface-card-header">
          <h3 className="surface-card-title">高危工具调用审批（{approvals.length}）</h3>
        </div>
        <Table
          rowKey="approval_id"
          size="small"
          dataSource={approvals}
          pagination={{ pageSize: 8 }}
          columns={[
            { title: '产品 / 主机', render: (_, r) => <span><Tag>{r.product}</Tag><span className="mono">{r.host_id}</span></span> },
            { title: '工具调用', dataIndex: 'tool_name', render: (v) => <span className="mono" style={{ fontWeight: 600 }}>{v}</span> },
            { title: '参数哈希', dataIndex: 'params_sha256', render: (v) => <span className="mono">{String(v || '').slice(0, 14)}…</span> },
            { title: '状态', dataIndex: 'state', render: (v) => <Tag color={v === 'pending' ? 'warning' : v === 'approved' ? 'success' : 'error'}>{v}</Tag> },
            { title: '请求时间', dataIndex: 'requested_at', render: (v) => formatTime(v) },
            {
              title: '处置',
              render: (_, r) =>
                r.state === 'pending' ? (
                  <Space size="small">
                    <Button size="small" type="primary" disabled={!canGovern} onClick={() => resolveApproval(r.approval_id, 'approved')}>
                      批准
                    </Button>
                    <Button size="small" danger disabled={!canGovern} onClick={() => resolveApproval(r.approval_id, 'denied')}>
                      拒绝
                    </Button>
                  </Space>
                ) : (
                  <span style={{ fontSize: 12, color: '#8a97ad' }}>{r.resolved_by || '自动超时'}</span>
                ),
            },
          ]}
        />
      </div>

      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">资产准入事务（{admissions.length}）</h3>
        </div>
        <Table
          rowKey="admission_id"
          size="small"
          dataSource={admissions}
          pagination={false}
          columns={[
            { title: '准入 ID', dataIndex: 'admission_id', render: (v) => <span className="mono">{v}</span> },
            { title: '实例', dataIndex: 'asset_instance_id', render: (v) => <span className="mono">{v}</span> },
            { title: '产品', dataIndex: 'product_id', render: (v) => <Tag>{v || '—'}</Tag> },
            { title: '状态', dataIndex: 'state', render: (v) => <Tag color={v === 'verified' ? 'success' : 'processing'}>{v}</Tag> },
            { title: '实机加载校验', dataIndex: 'product_loaded', render: (v) => (v ? <Tag color="success">已核验加载</Tag> : <Tag>未核验</Tag>) },
            {
              title: '动作',
              render: (_, r) => (
                <Space size="small">
                  {r.state === 'pending_approval' && (
                    <Button size="small" type="primary" disabled={!canGovern} onClick={() => transitionAdmission(r.admission_id, 'approve')}>
                      批准
                    </Button>
                  )}
                  {r.state === 'approved' && (
                    <Button size="small" disabled={!canGovern} onClick={() => transitionAdmission(r.admission_id, 'install')}>
                      安装
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}

/* ---------- 3. 安全事件工单 ---------- */
function IncidentsView({ canGovern, refreshTick }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest('/api/v1/incidents');
      setItems(res.items || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const handleCreate = async (vals) => {
    try {
      await apiRequest('/api/v1/incidents', { method: 'POST', body: vals });
      setOpen(false);
      form.resetFields();
      message.success('事件工单已创建');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleTransition = async (id, status) => {
    try {
      await apiRequest(`/api/v1/incidents/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } });
      message.success(`工单状态已更新为 ${status}`);
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const NEXT = { open: 'investigating', investigating: 'mitigated', mitigated: 'closed' };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <ExclamationCircleOutlined />
          </div>
          <div>
            <h1 className="page-title">安全事件工单</h1>
            <p className="page-subtitle">安全防护 / 事件工单 · 关联证据链、处置流转与复测关闭</p>
          </div>
        </div>
        <Space>
          <Button type="primary" icon={<PlusOutlined />} disabled={!canGovern} onClick={() => setOpen(true)}>
            新建工单
          </Button>
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
            刷新
          </Button>
        </Space>
      </div>

      <div className="surface-card">
        <Table
          rowKey="incident_id"
          loading={loading}
          dataSource={items}
          columns={[
            { title: '标题', dataIndex: 'title', render: (v, r) => <div><strong>{v}</strong><div className="mono" style={{ fontSize: 11, color: '#8a97ad' }}>{r.incident_id}</div></div> },
            { title: '级别', dataIndex: 'severity', render: (v) => <Tag color={v === 'critical' ? 'error' : v === 'high' ? 'warning' : 'blue'}>{v}</Tag> },
            { title: '状态', dataIndex: 'status', render: (v) => <Tag color={v === 'closed' ? 'success' : 'processing'}>{v}</Tag> },
            { title: '摘要', dataIndex: 'summary' },
            { title: '创建时间', dataIndex: 'opened_at', render: (v) => formatTime(v) },
            {
              title: '推进状态',
              render: (_, r) =>
                NEXT[r.status] ? (
                  <Button size="small" disabled={!canGovern} onClick={() => handleTransition(r.incident_id, NEXT[r.status])}>
                    推进→{NEXT[r.status]}
                  </Button>
                ) : (
                  <Tag color="success">已关闭</Tag>
                ),
            },
          ]}
        />
      </div>

      <Modal title="新建安全事件工单" open={open} onCancel={() => setOpen(false)} onOk={() => form.submit()}>
        <Form form={form} layout="vertical" onFinish={handleCreate} initialValues={{ severity: 'high' }}>
          <Form.Item name="title" label="标题" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="severity" label="严重级别" rules={[{ required: true }]}>
            <Select options={['critical', 'high', 'medium', 'low'].map((v) => ({ value: v, label: v }))} />
          </Form.Item>
          <Form.Item name="summary" label="摘要" rules={[{ required: true }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
