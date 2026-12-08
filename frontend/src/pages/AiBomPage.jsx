import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import {
  ApiOutlined,
  AppstoreOutlined,
  CopyOutlined,
  DesktopOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { apiRequest, formatTime, shortHash } from '../api';

const { Text } = Typography;

export default function AiBomPage({ mode, user, refreshTick }) {
  const canManageUsers = user?.role === 'admin';
  const canGovern = ['admin', 'operator'].includes(user?.role);

  if (mode === 'endpoints') return <EndpointsView canManageUsers={canManageUsers} refreshTick={refreshTick} />;
  if (mode === 'capabilities') return <CapabilitiesView refreshTick={refreshTick} />;
  return <AssetsView canGovern={canGovern} refreshTick={refreshTick} />;
}

/* ---------- 1. 终端与一次性注册码 (AI BOM / 终端) ---------- */
function EndpointsView({ canManageUsers, refreshTick }) {
  const [devices, setDevices] = useState([]);
  const [codes, setCodes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [issuedCode, setIssuedCode] = useState(null);
  const [enrollModal, setEnrollModal] = useState(false);
  const [directModal, setDirectModal] = useState(false);
  const [createdToken, setCreatedToken] = useState(null);
  const [bindModal, setBindModal] = useState(null);
  const [form] = Form.useForm();
  const [directForm] = Form.useForm();
  const [bindForm] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const [devRes, codeRes] = await Promise.all([
        apiRequest('/api/devices').catch(() => ({ devices: [] })),
        apiRequest('/api/devices/enrollment-codes').catch(() => ({ codes: [] })),
      ]);
      setDevices(devRes.devices || []);
      setCodes(codeRes.codes || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const copyText = (val, label = '内容') => {
    navigator.clipboard?.writeText(val);
    message.success(`已复制${label}`);
  };

  const handleIssueCode = async (vals) => {
    try {
      const res = await apiRequest('/api/devices/enrollment-codes', { method: 'POST', body: vals });
      setIssuedCode(res);
      setEnrollModal(false);
      form.resetFields();
      message.success('已生成一次性注册码（明文仅展示一次）');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleDirectEnroll = async (vals) => {
    try {
      const res = await apiRequest('/api/devices', { method: 'POST', body: { label: vals.label } });
      if (vals.host_id) {
        await apiRequest(`/api/devices/${encodeURIComponent(res.device_id)}`, {
          method: 'PATCH',
          body: { host_id: vals.host_id },
        });
      }
      setCreatedToken(res);
      setDirectModal(false);
      directForm.resetFields();
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleRotate = async (deviceId) => {
    try {
      const res = await apiRequest(`/api/devices/${encodeURIComponent(deviceId)}/rotate-token`, {
        method: 'POST',
        body: {},
      });
      setCreatedToken(res);
      message.success('设备令牌已轮换');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleStatus = async (deviceId, status) => {
    try {
      await apiRequest(`/api/devices/${encodeURIComponent(deviceId)}`, {
        method: 'PATCH',
        body: { status },
      });
      message.success(`设备状态已更新为 ${status}`);
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleBindHost = async (vals) => {
    try {
      await apiRequest(`/api/devices/${encodeURIComponent(bindModal.device_id)}`, {
        method: 'PATCH',
        body: { host_id: vals.host_id },
      });
      setBindModal(null);
      bindForm.resetFields();
      message.success('主机绑定成功（绑定后不可篡改）');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleRevokeCode = async (codeId) => {
    try {
      await apiRequest(`/api/devices/enrollment-codes/${encodeURIComponent(codeId)}`, { method: 'DELETE' });
      message.success('注册码已吊销');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const deviceCols = [
    {
      title: '端点标签',
      dataIndex: 'label',
      render: (v, r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{v}</div>
          <div className="mono" style={{ fontSize: 11, color: '#8a97ad' }}>
            {r.device_id}
          </div>
        </div>
      ),
    },
    {
      title: '绑定主机 (host_id)',
      dataIndex: 'host_id',
      render: (v, r) =>
        v ? (
          <Tag className="mono">{v}</Tag>
        ) : (
          <Button
            size="small"
            disabled={!canManageUsers}
            onClick={() => {
              setBindModal(r);
              bindForm.resetFields();
            }}
          >
            绑定主机
          </Button>
        ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      render: (v) => (
        <Tag color={v === 'active' ? 'success' : v === 'disabled' ? 'warning' : 'default'}>
          {v === 'active' ? '在线 / 活跃' : v === 'disabled' ? '已停用' : '已吊销'}
        </Tag>
      ),
    },
    { title: '最近上报', dataIndex: 'last_seen_at', render: (v) => formatTime(v) },
    { title: '注册时间', dataIndex: 'enrolled_at', render: (v) => formatTime(v) },
    {
      title: '操作',
      render: (_, r) => (
        <Space size="small">
          <Popconfirm title="轮换后旧令牌立即失效，确认？" onConfirm={() => handleRotate(r.device_id)}>
            <Button size="small" icon={<SyncOutlined />} disabled={!canManageUsers || r.status === 'revoked'}>
              轮换令牌
            </Button>
          </Popconfirm>
          {r.status === 'active' && (
            <Popconfirm title="吊销后该设备无法继续上报，确认？" onConfirm={() => handleStatus(r.device_id, 'revoked')}>
              <Button size="small" danger disabled={!canManageUsers}>
                吊销
              </Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  const codeCols = [
    { title: '注册码 ID', dataIndex: 'code_id', render: (v) => <span className="mono">{v}</span> },
    { title: '预绑定标签', dataIndex: 'label', render: (v) => v || '—' },
    { title: '预绑定主机', dataIndex: 'host_id', render: (v) => (v ? <Tag className="mono">{v}</Tag> : '不限') },
    {
      title: '状态',
      dataIndex: 'status',
      render: (v) => (
        <Tag color={v === 'active' ? 'processing' : v === 'used' ? 'success' : v === 'expired' ? 'warning' : 'default'}>
          {v}
        </Tag>
      ),
    },
    { title: '过期时间', dataIndex: 'expires_at', render: (v) => formatTime(v) },
    { title: '签发人', dataIndex: 'created_by' },
    {
      title: '操作',
      render: (_, r) =>
        r.status === 'active' ? (
          <Button size="small" danger disabled={!canManageUsers} onClick={() => handleRevokeCode(r.code_id)}>
            吊销
          </Button>
        ) : (
          <span className="mono" style={{ fontSize: 11, color: '#8a97ad' }}>
            {r.device_id || '—'}
          </span>
        ),
    },
  ];

  const redeemCmd = issuedCode
    ? `curl -sk -X POST ${window.location.origin}/api/devices/redeem -H 'Content-Type: application/json' -d '${JSON.stringify({
        code: issuedCode.code,
        ...(issuedCode.label ? {} : { label: 'my-dev-box' }),
        ...(issuedCode.host_id ? {} : { host_id: 'host_my_dev' }),
      })}'`
    : '';

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <DesktopOutlined />
          </div>
          <div>
            <h1 className="page-title">终端资产与注册</h1>
            <p className="page-subtitle">AI BOM / 终端 · 设备凭据独立于控制台会话，支持 15 分钟一次性注册码与密钥轮换</p>
          </div>
        </div>
        <Space>
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
            刷新
          </Button>
          <Button icon={<PlusOutlined />} disabled={!canManageUsers} onClick={() => setDirectModal(true)}>
            直接登记设备
          </Button>
          <Button type="primary" icon={<KeyOutlined />} disabled={!canManageUsers} onClick={() => setEnrollModal(true)}>
            生成一次性注册码
          </Button>
        </Space>
      </div>

      {!canManageUsers && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 14 }}
          message="当前账号非管理员角色（MANAGE_USERS），仅支持查看终端或需管理员签发注册码。"
        />
      )}

      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">已接入终端（{devices.length}）</h3>
        </div>
        <Table rowKey="device_id" columns={deviceCols} dataSource={devices} loading={loading} pagination={false} />

        {/* Axivow-style Dashed Enrollment Box */}
        <div className="enroll-dashed">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, color: '#0a1733' }}>注册并安装端点 Agent</div>
              <div style={{ fontSize: 12.5, color: '#5b6b84', marginTop: 4 }}>
                一次性注册码默认 <strong>15 分钟（900s）有效</strong>、单次消费、磁盘 0600 仅存 SHA-256 哈希；端点配置文件强制校验 0600 权限。
              </div>
            </div>
            <Space>
              {issuedCode && (
                <Tag color="cyan" className="mono" style={{ fontSize: 13, padding: '4px 10px' }}>
                  {issuedCode.code}
                </Tag>
              )}
              {issuedCode ? (
                <Button icon={<CopyOutlined />} onClick={() => copyText(issuedCode.code, '注册码')}>
                  复制注册码
                </Button>
              ) : (
                <Button type="primary" ghost disabled={!canManageUsers} onClick={() => setEnrollModal(true)}>
                  立即生成注册码
                </Button>
              )}
            </Space>
          </div>
          {issuedCode && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 11.5, color: '#5b6b84', marginBottom: 6 }}>
                端点换取设备令牌命令（过期时间 {formatTime(issuedCode.expires_at)}）：
              </div>
              <div className="code-evidence" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <span>{redeemCmd}</span>
                <Button size="small" onClick={() => copyText(redeemCmd, '换取命令')}>
                  复制
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="surface-card" style={{ marginTop: 14 }}>
        <div className="surface-card-header">
          <h3 className="surface-card-title">一次性注册码台账（{codes.length}）</h3>
        </div>
        <Table rowKey="code_id" columns={codeCols} dataSource={codes} size="small" pagination={{ pageSize: 8 }} />
      </div>

      <Modal
        title="签发一次性端点注册码"
        open={enrollModal}
        onCancel={() => setEnrollModal(false)}
        onOk={() => form.submit()}
        okText="生成注册码"
      >
        <Form form={form} layout="vertical" onFinish={handleIssueCode} initialValues={{ ttl_seconds: 900 }}>
          <Form.Item name="label" label="预绑定设备标签（可选）">
            <Input placeholder="例如 dev-linux-02（留空则由端点换取时填写）" />
          </Form.Item>
          <Form.Item name="host_id" label="预绑定主机 ID（可选）">
            <Input placeholder="例如 host_dev_02（预绑定后不可篡改）" />
          </Form.Item>
          <Form.Item name="ttl_seconds" label="有效期（秒，60–3600，默认 900 = 15 分钟）">
            <InputNumber min={60} max={3600} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="直接登记设备"
        open={directModal}
        onCancel={() => setDirectModal(false)}
        onOk={() => directForm.submit()}
      >
        <Form form={directForm} layout="vertical" onFinish={handleDirectEnroll}>
          <Form.Item name="label" label="设备标签" rules={[{ required: true, message: '请填写设备标签' }]}>
            <Input placeholder="agentsec-lab" />
          </Form.Item>
          <Form.Item name="host_id" label="主机 ID（可选）">
            <Input placeholder="host_lab_01" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`绑定主机 · ${bindModal?.label || ''}`}
        open={Boolean(bindModal)}
        onCancel={() => setBindModal(null)}
        onOk={() => bindForm.submit()}
      >
        <Form form={bindForm} layout="vertical" onFinish={handleBindHost}>
          <Form.Item name="host_id" label="host_id（一旦绑定不可修改）" rules={[{ required: true }]}>
            <Input placeholder="host_prod_01" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="设备明文令牌（仅展示一次，请立即保存）"
        open={Boolean(createdToken)}
        onCancel={() => setCreatedToken(null)}
        footer={[
          <Button key="copy" type="primary" icon={<CopyOutlined />} onClick={() => copyText(createdToken?.token || '', '设备令牌')}>
            复制令牌
          </Button>,
          <Button key="close" onClick={() => setCreatedToken(null)}>
            关闭
          </Button>,
        ]}
      >
        <Descriptions column={1} bordered size="small">
          <Descriptions.Item label="Device ID">
            <span className="mono">{createdToken?.device_id}</span>
          </Descriptions.Item>
          <Descriptions.Item label="Bearer Token">
            <span className="mono" style={{ wordBreak: 'break-all' }}>{createdToken?.token}</span>
          </Descriptions.Item>
        </Descriptions>
      </Modal>
    </div>
  );
}

/* ---------- 2. 资产台账与发布方信任 (AI BOM / 资产台账) ---------- */
function AssetsView({ canGovern, refreshTick }) {
  const [assets, setAssets] = useState([]);
  const [publishers, setPublishers] = useState([]);
  const [filterKind, setFilterKind] = useState('all');
  const [loading, setLoading] = useState(false);
  const [traceData, setTraceData] = useState(null);
  const [assetModal, setAssetModal] = useState(false);
  const [pubModal, setPubModal] = useState(false);
  const [assetForm] = Form.useForm();
  const [pubForm] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const [aRes, pRes] = await Promise.all([
        apiRequest('/api/v1/assets').catch(() => ({ items: [] })),
        apiRequest('/api/v1/publishers').catch(() => ({ items: [] })),
      ]);
      setAssets(aRes.items || []);
      setPublishers(pRes.items || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const kinds = ['all', ...Array.from(new Set(assets.map((it) => it.asset?.asset_kind).filter(Boolean)))];
  const filtered = filterKind === 'all' ? assets : assets.filter((it) => it.asset?.asset_kind === filterKind);

  const openTrace = async (assetId) => {
    try {
      const res = await apiRequest(`/api/v1/assets/${encodeURIComponent(assetId)}`);
      setTraceData(res);
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleRegisterAsset = async (vals) => {
    try {
      await apiRequest('/api/v1/assets', { method: 'POST', body: vals });
      setAssetModal(false);
      assetForm.resetFields();
      message.success('资产已登记');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleRegisterPublisher = async (vals) => {
    try {
      await apiRequest('/api/v1/publishers', { method: 'POST', body: { ...vals, algorithm: 'ed25519' } });
      setPubModal(false);
      pubForm.resetFields();
      message.success('Ed25519 发布方已登记');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleRevokePub = async (id) => {
    try {
      await apiRequest(`/api/v1/publishers/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} });
      message.success('发布方已吊销');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const cols = [
    {
      title: '组件名称',
      render: (_, r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.asset?.name}</div>
          <div className="mono" style={{ fontSize: 11, color: '#8a97ad' }}>
            {r.asset?.asset_id}
          </div>
        </div>
      ),
    },
    {
      title: '类型',
      render: (_, r) => <Tag className="mono">{r.asset?.asset_kind}</Tag>,
    },
    {
      title: '来源 / 仓库',
      render: (_, r) => <span className="mono" style={{ fontSize: 12 }}>{r.asset?.source_uri || '—'}</span>,
    },
    {
      title: '实例与三态',
      render: (_, r) => {
        const inst = r.instances || [];
        if (!inst.length) return <Tag>未部署实例</Tag>;
        return (
          <Space wrap size={[4, 4]}>
            {inst.map((i) => (
              <Tag key={i.instance_id} color={i.activation_state === 'running' ? 'success' : 'blue'}>
                {i.host_id || i.instance_id} · {i.activation_state || i.install_state || 'installed'}
              </Tag>
            ))}
          </Space>
        );
      },
    },
    {
      title: '操作',
      render: (_, r) => (
        <Button size="small" onClick={() => openTrace(r.asset?.asset_id)}>
          全链路证据
        </Button>
      ),
    },
  ];

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <AppstoreOutlined />
          </div>
          <div>
            <h1 className="page-title">AI BOM 资产台账</h1>
            <p className="page-subtitle">统一盘点 Skill / MCP / Hook 组件，关联发布方 Ed25519 验签与安装/启用/运行三态</p>
          </div>
        </div>
        <Space>
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
            刷新
          </Button>
          <Button icon={<SafetyOutlined />} disabled={!canGovern} onClick={() => setPubModal(true)}>
            登记发布方公钥
          </Button>
          <Button type="primary" icon={<PlusOutlined />} disabled={!canGovern} onClick={() => setAssetModal(true)}>
            登记资产
          </Button>
        </Space>
      </div>

      <div className="surface-card">
        <div className="surface-card-header">
          <Space wrap>
            {kinds.map((k) => (
              <Button
                key={k}
                size="small"
                type={filterKind === k ? 'primary' : 'default'}
                onClick={() => setFilterKind(k)}
              >
                {k === 'all' ? `全部 (${assets.length})` : k}
              </Button>
            ))}
          </Space>
        </div>
        <Table rowKey={(r) => r.asset?.asset_id} columns={cols} dataSource={filtered} loading={loading} pagination={{ pageSize: 10 }} />
      </div>

      <div className="surface-card" style={{ marginTop: 14 }}>
        <div className="surface-card-header">
          <h3 className="surface-card-title">Ed25519 受信任发布方（{publishers.length}）</h3>
        </div>
        <Table
          rowKey="publisher_id"
          size="small"
          dataSource={publishers}
          pagination={false}
          columns={[
            { title: '发布方', dataIndex: 'name', render: (v, r) => <span><strong>{v}</strong> <Text type="secondary" className="mono">({r.publisher_id})</Text></span> },
            { title: '算法', dataIndex: 'algorithm', render: (v) => <Tag className="mono">{v}</Tag> },
            { title: '公钥摘要', dataIndex: 'public_key', render: (v) => <span className="mono">{shortHash(v, 24)}</span> },
            { title: '状态', dataIndex: 'status', render: (v) => <Tag color={v === 'active' ? 'success' : 'default'}>{v}</Tag> },
            {
              title: '操作',
              render: (_, r) =>
                r.status === 'active' ? (
                  <Popconfirm title="确认吊销该发布方信任？" onConfirm={() => handleRevokePub(r.publisher_id)}>
                    <Button size="small" danger disabled={!canGovern}>
                      吊销
                    </Button>
                  </Popconfirm>
                ) : (
                  '已吊销'
                ),
            },
          ]}
        />
      </div>

      <Drawer
        title={`资产全链路证据 · ${traceData?.asset?.name || ''}`}
        width={680}
        open={Boolean(traceData)}
        onClose={() => setTraceData(null)}
      >
        {traceData && (
          <div className="code-evidence">{JSON.stringify(traceData, null, 2)}</div>
        )}
      </Drawer>

      <Modal title="登记 AI 资产" open={assetModal} onCancel={() => setAssetModal(false)} onOk={() => assetForm.submit()}>
        <Form form={assetForm} layout="vertical" onFinish={handleRegisterAsset} initialValues={{ asset_kind: 'skill' }}>
          <Form.Item name="name" label="资产名称" rules={[{ required: true }]}>
            <Input placeholder="例如 release-notes-helper" />
          </Form.Item>
          <Form.Item name="asset_kind" label="类型" rules={[{ required: true }]}>
            <Select options={['skill', 'mcp_server', 'prompt', 'hook'].map((v) => ({ value: v, label: v }))} />
          </Form.Item>
          <Form.Item name="source_uri" label="来源 URI">
            <Input placeholder="https://github.com/..." />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title="登记 Ed25519 发布方公钥" open={pubModal} onCancel={() => setPubModal(false)} onOk={() => pubForm.submit()}>
        <Form form={pubForm} layout="vertical" onFinish={handleRegisterPublisher}>
          <Form.Item name="name" label="发布方名称" rules={[{ required: true }]}>
            <Input placeholder="internal-sec-team" />
          </Form.Item>
          <Form.Item name="public_key" label="32 字节 Ed25519 公钥（64 位 Hex 或 Base64）" rules={[{ required: true }]}>
            <Input.TextArea rows={2} className="mono" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

/* ---------- 3. 产品能力矩阵 (AI BOM / 产品能力矩阵) ---------- */
function CapabilitiesView({ refreshTick }) {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest('/api/v1/products');
      setProducts(res.products || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <ApiOutlined />
          </div>
          <div>
            <h1 className="page-title">Agent 产品能力矩阵</h1>
            <p className="page-subtitle">各产品协议差异封装在 Adapter 中，未支持的事件与未验证能力明确标注，绝不把「未检查」当作通过</p>
          </div>
        </div>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
          刷新
        </Button>
      </div>

      <div className="surface-card">
        <Table
          rowKey={(r) => `${r.product_id}-${r.product_version}`}
          loading={loading}
          dataSource={products}
          pagination={false}
          columns={[
            {
              title: '产品与实测版本',
              render: (_, r) => (
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{r.product_id}</div>
                  <div className="mono" style={{ fontSize: 11.5, color: '#5b6b84' }}>
                    v{r.product_version} · {r.vendor}
                  </div>
                </div>
              ),
            },
            {
              title: '接入方式',
              render: (_, r) => (
                <div>
                  <Tag className="mono">{r.hook_transport}</Tag>
                  <div className="mono" style={{ fontSize: 11, color: '#8a97ad', marginTop: 4 }}>
                    {r.collector_id}
                  </div>
                </div>
              ),
            },
            {
              title: 'Hook 事件能力',
              render: (_, r) => (
                <Space wrap size={[4, 4]}>
                  {(r.events || []).map((ev) => (
                    <Tag key={ev.event_type} color={ev.supported ? 'success' : 'default'}>
                      {ev.event_type}
                      {ev.blocking_supported ? ' · 可拦截' : ev.supported ? ' · 仅观察' : ' · 未支持'}
                    </Tag>
                  ))}
                </Space>
              ),
            },
            {
              title: '审批与改写边界',
              render: (_, r) => (
                <Space direction="vertical" size={4}>
                  <Tag color={r.mediated_approval_supported ? 'processing' : 'default'}>
                    Axivow 代理审批：{r.mediated_approval_supported ? '支持' : '不支持'}
                  </Tag>
                  <Tag color="warning">
                    Redact updatedInput：{r.product_id === 'codex' ? '不支持（显式禁用）' : '仅单测 · 真实产品未实测'}
                  </Tag>
                </Space>
              ),
            },
            {
              title: '缺失字段 / 边界声明',
              render: (_, r) => (
                <div style={{ fontSize: 12, color: '#5b6b84', maxWidth: 280 }}>
                  {r.unsupported_fields?.length ? (
                    <div style={{ marginBottom: 4 }}>
                      缺失字段：<span className="mono">{r.unsupported_fields.join(', ')}</span>
                    </div>
                  ) : null}
                  <div>{r.boundary || r.unsupported_reason || '—'}</div>
                </div>
              ),
            },
          ]}
        />

        <div className="honesty-banner">
          <span className="honesty-pill">能力诚实声明</span>
          <span>
            当前实测接入 3 款 CLI Agent（Claude Code / Codex / qwen-code）。未接入产品与未在真实产品上实测的控制点（如 Redact <code>updatedInput</code>、隔离沙箱动态执行）均显式标注，不计入已覆盖。
          </span>
        </div>
      </div>
    </div>
  );
}
