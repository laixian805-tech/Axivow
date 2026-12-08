import React, { useEffect, useState } from 'react';
import {
  Button,
  Descriptions,
  Form,
  Input,
  message,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import {
  AuditOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { apiRequest, formatTime } from '../api';

export default function SystemPage({ mode, user, refreshTick }) {
  const isAdmin = user?.role === 'admin';
  if (mode === 'audit') return <AuditLogView isAdmin={isAdmin} refreshTick={refreshTick} />;
  return <UsersRetentionView user={user} isAdmin={isAdmin} refreshTick={refreshTick} />;
}

/* ---------- 1. 审计日志 (System → Audit Log) ---------- */
function AuditLogView({ isAdmin, refreshTick }) {
  const [events, setEvents] = useState([]);
  const [actorKind, setActorKind] = useState();
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (actorKind) qs.set('actor_kind', actorKind);
      const res = await apiRequest(`/api/audit?${qs.toString()}`);
      setEvents(res.events || []);
    } catch (e) {
      message.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) load();
  }, [refreshTick, actorKind, isAdmin]);

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <AuditOutlined />
          </div>
          <div>
            <h1 className="page-title">系统审计日志</h1>
            <p className="page-subtitle">系统管理 / 审计日志 · 每次 API 请求记录身份类型、动作、结果与脱敏摘要，不记录口令与令牌</p>
          </div>
        </div>
        <Space>
          <Select
            allowClear
            placeholder="筛选主体类型"
            style={{ width: 160 }}
            value={actorKind}
            onChange={setActorKind}
            options={[
              { value: 'console_user', label: '控制台用户' },
              { value: 'device', label: '端点设备' },
              { value: 'anonymous', label: '未认证' },
            ]}
          />
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading} disabled={!isAdmin}>
            刷新
          </Button>
        </Space>
      </div>

      <div className="surface-card">
        <Table
          rowKey="audit_id"
          size="small"
          loading={loading}
          dataSource={events}
          pagination={{ pageSize: 15 }}
          columns={[
            { title: '时间', dataIndex: 'occurred_at', render: (v) => formatTime(v), width: 170 },
            { title: '主体类型', dataIndex: 'actor_kind', render: (v) => <Tag>{v}</Tag>, width: 115 },
            { title: '操作者', dataIndex: 'actor_id', render: (v) => <span className="mono">{v}</span> },
            { title: '动作', dataIndex: 'action', render: (v) => <span className="mono">{v}</span> },
            { title: '结果', dataIndex: 'outcome', render: (v) => <Tag color={v === 'success' ? 'success' : v === 'denied' ? 'error' : 'warning'}>{v}</Tag>, width: 90 },
            { title: 'Request ID', dataIndex: 'request_id', render: (v) => <span className="mono">{v}</span> },
            { title: '摘要', dataIndex: 'detail', render: (v) => <span className="mono" style={{ fontSize: 11.5 }}>{v ? JSON.stringify(v) : '—'}</span> },
          ]}
        />
      </div>
    </div>
  );
}

/* ---------- 2. 用户、改密、数据保留与健康诊断 ---------- */
function UsersRetentionView({ user, isAdmin, refreshTick }) {
  const [users, setUsers] = useState([]);
  const [rules, setRules] = useState([]);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(false);
  const [userModal, setUserModal] = useState(false);
  const [pwModal, setPwModal] = useState(false);
  const [userForm] = Form.useForm();
  const [pwForm] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const [uRes, rRes, hRes] = await Promise.all([
        isAdmin ? apiRequest('/api/users').catch(() => ({ users: [] })) : Promise.resolve({ users: [] }),
        apiRequest('/api/retention').catch(() => ({ rules: [] })),
        apiRequest('/api/health').catch(() => null),
      ]);
      setUsers(uRes.users || []);
      setRules(rRes.rules || []);
      setHealth(hRes);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const handleCreateUser = async (vals) => {
    try {
      await apiRequest('/api/users', { method: 'POST', body: vals });
      setUserModal(false);
      userForm.resetFields();
      message.success('用户已创建');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleToggleDisable = async (record) => {
    try {
      await apiRequest(`/api/users/${encodeURIComponent(record.user_id)}`, {
        method: 'PATCH',
        body: { disabled: !record.disabled_at },
      });
      message.success('账号状态已更新');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const handleChangePw = async (vals) => {
    try {
      await apiRequest(`/api/users/${encodeURIComponent(user.user_id)}/password`, {
        method: 'POST',
        body: { old_password: vals.old_password, new_password: vals.new_password },
      });
      setPwModal(false);
      pwForm.resetFields();
      message.success('口令已更新');
    } catch (e) {
      message.error(e.message);
    }
  };

  const handlePrune = async () => {
    try {
      const res = await apiRequest('/api/retention/prune', { method: 'POST', body: {} });
      message.success(`清理完成：${JSON.stringify(res)}`);
    } catch (e) {
      message.error(e.message);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-icon-box">
            <SettingOutlined />
          </div>
          <div>
            <h1 className="page-title">用户权限、数据保留与运行状态</h1>
            <p className="page-subtitle">系统管理 / 系统配置 · 服务端逐请求 RBAC 校验，支持首次登录强制改密</p>
          </div>
        </div>
        <Space>
          <Button icon={<KeyOutlined />} onClick={() => setPwModal(true)}>
            修改我的口令
          </Button>
          {isAdmin && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setUserModal(true)}>
              新建用户
            </Button>
          )}
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
            刷新
          </Button>
        </Space>
      </div>

      {health && (
        <div className="surface-card" style={{ marginBottom: 14 }}>
          <div className="surface-card-header">
            <h3 className="surface-card-title">控制面运行诊断（/api/health）</h3>
            <Tag color="success">自托管控制面正常</Tag>
          </div>
          <Descriptions size="small" column={{ xs: 1, sm: 2, md: 4 }} bordered>
            <Descriptions.Item label="存储方言"><span className="mono">{health.storage_dialect}</span></Descriptions.Item>
            <Descriptions.Item label="绑定地址"><span className="mono">{health.bind}</span></Descriptions.Item>
            <Descriptions.Item label="SSE 实时订阅数"><span className="mono">{health.sse_subscribers}</span></Descriptions.Item>
            <Descriptions.Item label="异步入库队列"><span className="mono">depth={health.async_ingest?.queue_depth ?? 0}</span></Descriptions.Item>
          </Descriptions>
        </div>
      )}

      {isAdmin && (
        <div className="surface-card" style={{ marginBottom: 14 }}>
          <div className="surface-card-header">
            <h3 className="surface-card-title">控制台账号（{users.length}）</h3>
          </div>
          <Table
            rowKey="user_id"
            size="small"
            dataSource={users}
            pagination={false}
            columns={[
              { title: '用户名', dataIndex: 'username', render: (v) => <strong>{v}</strong> },
              { title: '角色', dataIndex: 'role', render: (v) => <Tag color={v === 'admin' ? 'blue' : v === 'operator' ? 'cyan' : 'default'}>{v}</Tag> },
              { title: '状态', render: (_, r) => <Tag color={r.disabled_at ? 'error' : 'success'}>{r.disabled_at ? '已停用' : '正常'}</Tag> },
              { title: '创建时间', dataIndex: 'created_at', render: (v) => formatTime(v) },
              {
                title: '操作',
                render: (_, r) =>
                  r.user_id !== user.user_id ? (
                    <Button size="small" onClick={() => handleToggleDisable(r)}>
                      {r.disabled_at ? '启用' : '停用'}
                    </Button>
                  ) : (
                    <Tag>当前账号</Tag>
                  ),
              },
            ]}
          />
        </div>
      )}

      <div className="surface-card">
        <div className="surface-card-header">
          <h3 className="surface-card-title">数据保留策略</h3>
          {isAdmin && <Button size="small" onClick={handlePrune}>立即执行清理</Button>}
        </div>
        <Table
          rowKey="data_kind"
          size="small"
          dataSource={rules}
          pagination={false}
          columns={[
            { title: '数据类型', dataIndex: 'data_kind', render: (v) => <span className="mono">{v}</span> },
            { title: '保留天数', dataIndex: 'retention_days', render: (v) => `${v} 天` },
            { title: '启用', dataIndex: 'enabled', render: (v) => <Tag color={v ? 'success' : 'default'}>{v ? '已启用' : '已关闭'}</Tag> },
            { title: '更新时间', dataIndex: 'updated_at', render: (v) => formatTime(v) },
          ]}
        />
      </div>

      <Modal title="新建控制台用户" open={userModal} onCancel={() => setUserModal(false)} onOk={() => userForm.submit()}>
        <Form form={userForm} layout="vertical" onFinish={handleCreateUser} initialValues={{ role: 'operator', must_change_password: true }}>
          <Form.Item name="username" label="用户名" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="password" label="初始口令（至少 12 位）" rules={[{ required: true, min: 12 }]}><Input.Password /></Form.Item>
          <Form.Item name="role" label="角色">
            <Select options={['viewer', 'operator', 'admin'].map((v) => ({ value: v, label: v }))} />
          </Form.Item>
          <Form.Item name="must_change_password" label="首次登录强制修改口令" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title="修改我的口令" open={pwModal} onCancel={() => setPwModal(false)} onOk={() => pwForm.submit()}>
        <Form form={pwForm} layout="vertical" onFinish={handleChangePw}>
          <Form.Item name="old_password" label="原口令" rules={[{ required: true }]}><Input.Password /></Form.Item>
          <Form.Item name="new_password" label="新口令（至少 12 位且不可与原口令相同）" rules={[{ required: true, min: 12 }]}><Input.Password /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
