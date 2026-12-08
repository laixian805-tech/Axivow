import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  ConfigProvider,
  Form,
  Input,
  Layout,
  Menu,
  message,
  Modal,
  Space,
  Tag,
} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {
  AlertOutlined,
  ApiOutlined,
  AppstoreOutlined,
  AuditOutlined,
  CheckCircleOutlined,
  DashboardOutlined,
  DesktopOutlined,
  ExclamationCircleOutlined,
  EyeInvisibleOutlined,
  FileSearchOutlined,
  LockOutlined,
  LogoutOutlined,
  NodeIndexOutlined,
  SafetyCertificateOutlined,
  SafetyOutlined,
  SettingOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { apiRequest, UnauthenticatedError } from './api';
import OverviewPage from './pages/OverviewPage';
import AiBomPage from './pages/AiBomPage';
import RuntimePage from './pages/RuntimePage';
import ScanningPage from './pages/ScanningPage';
import GovernancePage from './pages/GovernancePage';
import SystemPage from './pages/SystemPage';

const { Sider, Content } = Layout;

const HASH_ALIAS = {
  runtime: 'executions',
  policy: 'policies',
  scan: 'scans',
};

function readInitialNav() {
  const raw = window.location.hash.replace(/^#/, '').trim();
  if (!raw) return 'overview';
  return HASH_ALIAS[raw] || raw;
}

const MENU_ITEMS = [
  { key: 'overview', icon: <DashboardOutlined />, label: '安全概览' },
  {
    key: 'group-aibom',
    icon: <AppstoreOutlined />,
    label: 'AI BOM',
    children: [
      { key: 'endpoints', icon: <DesktopOutlined />, label: '终端与注册' },
      { key: 'assets', icon: <AppstoreOutlined />, label: '资产台账' },
      { key: 'capabilities', icon: <ApiOutlined />, label: '产品能力矩阵' },
    ],
  },
  {
    key: 'group-runtime',
    icon: <AlertOutlined />,
    label: '运行时安全',
    children: [
      { key: 'runtime-alerts', icon: <AlertOutlined />, label: '运行时告警' },
      { key: 'shadow-dlp', icon: <EyeInvisibleOutlined />, label: '敏感与影子观测' },
      { key: 'executions', icon: <NodeIndexOutlined />, label: '执行归因与覆盖度' },
    ],
  },
  {
    key: 'group-scan',
    icon: <FileSearchOutlined />,
    label: '安全检测',
    children: [
      { key: 'scans', icon: <FileSearchOutlined />, label: 'Skill / MCP 检测' },
      { key: 'engines', icon: <ApiOutlined />, label: '引擎与模型' },
    ],
  },
  {
    key: 'group-protect',
    icon: <SafetyOutlined />,
    label: '安全防护',
    children: [
      { key: 'policies', icon: <SafetyOutlined />, label: '策略与灰度' },
      { key: 'admissions', icon: <CheckCircleOutlined />, label: '准入与审批' },
      { key: 'incidents', icon: <ExclamationCircleOutlined />, label: '事件工单' },
    ],
  },
  {
    key: 'group-system',
    icon: <SettingOutlined />,
    label: '系统管理',
    children: [
      { key: 'audit', icon: <AuditOutlined />, label: '审计日志' },
      { key: 'system', icon: <SettingOutlined />, label: '用户与保留策略' },
    ],
  },
];

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [activeKey, setActiveKey] = useState(readInitialNav);
  const [scanIdParam, setScanIdParam] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [sseConnected, setSseConnected] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [pwForm] = Form.useForm();

  const checkSession = async () => {
    try {
      const me = await apiRequest('/api/session');
      setUser(me);
    } catch {
      setUser(null);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    checkSession();
  }, []);

  // Auto refresh every 60s + SSE live sync
  useEffect(() => {
    if (!user || user.must_change_password) return;
    const timer = setInterval(() => setRefreshTick((t) => t + 1), 60000);
    let es;
    try {
      es = new EventSource('/api/v1/events/stream');
      es.onopen = () => setSseConnected(true);
      es.onmessage = () => setRefreshTick((t) => t + 1);
      es.onerror = () => setSseConnected(false);
    } catch {
      setSseConnected(false);
    }
    return () => {
      clearInterval(timer);
      if (es) es.close();
    };
  }, [user]);

  useEffect(() => {
    const onHash = () => setActiveKey(readInitialNav());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = (key, params = {}) => {
    setActiveKey(key);
    if (params.scanId) setScanIdParam(params.scanId);
    window.location.hash = `#${key}`;
  };

  const handleLogin = async (vals) => {
    setLoginLoading(true);
    try {
      const res = await apiRequest('/api/session', { method: 'POST', body: vals });
      setUser({
        user_id: res.user_id,
        username: res.username,
        role: res.role,
        must_change_password: Boolean(res.must_change_password),
      });
      message.success('已登录 ASGP 控制面');
    } catch (e) {
      message.error(e.message || '登录失败');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/session', { method: 'DELETE' });
    } catch {
      // ignore
    }
    setUser(null);
    setSseConnected(false);
  };

  const handleForceRotatePassword = async (vals) => {
    try {
      await apiRequest(`/api/users/${encodeURIComponent(user.user_id)}/password`, {
        method: 'POST',
        body: { old_password: vals.old_password, new_password: vals.new_password },
      });
      message.success('初始口令已修改，控制台已解锁');
      pwForm.resetFields();
      await checkSession();
    } catch (e) {
      if (e instanceof UnauthenticatedError) {
        setUser(null);
      } else {
        message.error(e.message);
      }
    }
  };

  const renderPage = () => {
    if (activeKey === 'overview') {
      return <OverviewPage onNavigate={navigate} refreshTick={refreshTick} sseConnected={sseConnected} />;
    }
    if (['endpoints', 'assets', 'capabilities'].includes(activeKey)) {
      return <AiBomPage mode={activeKey} user={user} refreshTick={refreshTick} />;
    }
    if (['runtime-alerts', 'shadow-dlp', 'executions'].includes(activeKey)) {
      return <RuntimePage mode={activeKey} user={user} refreshTick={refreshTick} />;
    }
    if (['scans', 'engines'].includes(activeKey)) {
      return <ScanningPage mode={activeKey} user={user} refreshTick={refreshTick} initialScanId={scanIdParam} />;
    }
    if (['policies', 'admissions', 'incidents'].includes(activeKey)) {
      return <GovernancePage mode={activeKey} user={user} refreshTick={refreshTick} />;
    }
    if (['audit', 'system'].includes(activeKey)) {
      return <SystemPage mode={activeKey} user={user} refreshTick={refreshTick} />;
    }
    return <OverviewPage onNavigate={navigate} refreshTick={refreshTick} sseConnected={sseConnected} />;
  };

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#3d3bf3',
          colorBgLayout: '#f4f6fa',
          colorText: '#0a1733',
          colorTextSecondary: '#5b6b84',
          colorBorderSecondary: '#e6ebf3',
          borderRadius: 8,
          fontFamily:
            '"Space Grotesk", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif',
        },
      }}
    >
      {checking ? null : !user ? (
        <div className="login-shell">
          <div className="login-hero">
            <div>
              <Space align="center" size={12}>
                <div className="asgp-brand-mark" style={{ width: 34, height: 34, fontSize: 15 }}>
                  A
                </div>
                <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.02em' }}>ASGP</span>
              </Space>
              <div
                className="mono"
                style={{ marginTop: 48, fontSize: 12, color: '#2fd4b5', letterSpacing: '0.08em' }}
              >
                ● ASGP // AGENT SECURITY GOVERNANCE PLATFORM
              </div>
              <h1 style={{ fontSize: 38, fontWeight: 700, lineHeight: 1.2, margin: '18px 0 18px', color: '#ffffff' }}>
                用 OS 层证据建立归属，
                <br />
                让 AI 风险可见、可控、可追溯。
              </h1>
              <p style={{ fontSize: 15, color: '#9fb0cd', maxWidth: 480, lineHeight: 1.7 }}>
                面向企业 AI Agent CLI 的自托管端-云协同安全治理平台：统一覆盖发现、检测、防护与治理四段闭环，无证据不归因，默认 fail-closed。
              </p>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14, borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 18 }}>
              {[
                ['01', '发现', 'AI BOM 台账与能力矩阵'],
                ['02', '检测', '静态 + 语义行级证据'],
                ['03', '防护', '三态响应与 OS 归因'],
                ['04', '治理', '灰度状态机与全量审计'],
              ].map(([n, t, d]) => (
                <div key={n}>
                  <div className="mono" style={{ fontSize: 11, color: '#2fd4b5' }}>{n}</div>
                  <div style={{ fontWeight: 600, marginTop: 4, color: '#ffffff' }}>{t}</div>
                  <div style={{ fontSize: 11.5, color: '#8fa0bf', marginTop: 2 }}>{d}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="login-form-pane">
            <div className="login-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
                <div className="page-icon-box"><SafetyCertificateOutlined /></div>
                <div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: '#0a1733' }}>登录 ASGP 控制台</div>
                  <div style={{ fontSize: 12, color: '#8a97ad' }}>所有判定与审计数据留存在自有控制面</div>
                </div>
              </div>
              <Form layout="vertical" onFinish={handleLogin} initialValues={{ username: 'admin' }}>
                <Form.Item name="username" label="账号" rules={[{ required: true, message: '请输入账号' }]}>
                  <Input prefix={<UserOutlined />} size="large" placeholder="admin" autoComplete="username" />
                </Form.Item>
                <Form.Item name="password" label="口令" rules={[{ required: true, message: '请输入口令' }]}>
                  <Input.Password prefix={<LockOutlined />} size="large" placeholder="输入管理员口令" autoComplete="current-password" />
                </Form.Item>
                <Button type="primary" htmlType="submit" size="large" block loading={loginLoading}>
                  登录控制面
                </Button>
              </Form>
            </div>
          </div>
        </div>
      ) : (
        <Layout className="asgp-layout">
          <Sider width={228} theme="light" className="asgp-sider" breakpoint="lg" collapsedWidth={64}>
            <div className="asgp-brand" onClick={() => navigate('overview')}>
              <div className="asgp-brand-mark">A</div>
              <div>
                <div className="asgp-brand-title">ASGP</div>
                <div className="asgp-brand-sub">AI Security Console</div>
              </div>
            </div>
            <div className="asgp-menu-scroll">
              <Menu
                mode="inline"
                className="asgp-menu"
                selectedKeys={[activeKey]}
                defaultOpenKeys={['group-aibom', 'group-runtime', 'group-scan', 'group-protect', 'group-system']}
                items={MENU_ITEMS}
                onClick={({ key }) => navigate(key)}
              />
            </div>
            <div className="asgp-sider-footer">
              <div className="asgp-selfhosted-badge">
                <span className="live-dot" />
                <span>自托管控制面</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Space size={6}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>{user.username}</span>
                  <Tag style={{ marginInlineEnd: 0, fontSize: 10.5 }}>{user.role}</Tag>
                </Space>
                <Button type="text" size="small" icon={<LogoutOutlined />} onClick={handleLogout}>
                  退出
                </Button>
              </div>
            </div>
          </Sider>

          <Layout style={{ background: '#f4f6fa' }}>
            <Content className="asgp-main">
              {user.must_change_password ? (
                <Modal
                  open
                  closable={false}
                  footer={null}
                  title="首次登录必须修改初始口令"
                >
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 14 }}
                    message="在修改初始口令前，服务端会拒绝除改密与登出外的所有 API 请求。"
                  />
                  <Form form={pwForm} layout="vertical" onFinish={handleForceRotatePassword}>
                    <Form.Item name="old_password" label="当前初始口令" rules={[{ required: true }]}>
                      <Input.Password />
                    </Form.Item>
                    <Form.Item name="new_password" label="新口令（至少 12 位）" rules={[{ required: true, min: 12 }]}>
                      <Input.Password />
                    </Form.Item>
                    <Space>
                      <Button type="primary" htmlType="submit">保存新口令并进入</Button>
                      <Button onClick={handleLogout}>退出登录</Button>
                    </Space>
                  </Form>
                </Modal>
              ) : (
                renderPage()
              )}
            </Content>
          </Layout>
        </Layout>
      )}
    </ConfigProvider>
  );
}
