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
  HomeOutlined,
  LockOutlined,
  LogoutOutlined,
  NodeIndexOutlined,
  SafetyCertificateOutlined,
  SafetyOutlined,
  SettingOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { apiRequest, UnauthenticatedError } from './api';
import BrandLogo from './components/BrandLogo';
import LandingPage from './pages/LandingPage';
import OverviewPage from './pages/OverviewPage';
import AiBomPage from './pages/AiBomPage';
import RuntimePage from './pages/RuntimePage';
import ScanningPage from './pages/ScanningPage';
import GovernancePage from './pages/GovernancePage';
import SystemPage from './pages/SystemPage';

const { Sider, Content } = Layout;

const LANDING_HASHES = new Set(['', 'top', 'demo', 'start', 'capabilities', 'architecture', 'showcase']);

const HASH_ALIAS = {
  console: 'overview',
  runtime: 'executions',
  policy: 'policies',
  scan: 'scans',
};

function parseRoute() {
  const raw = window.location.hash.replace(/^#/, '').trim();
  if (LANDING_HASHES.has(raw)) {
    return { view: 'landing', section: raw || null, page: 'overview' };
  }
  return { view: 'console', section: null, page: HASH_ALIAS[raw] || raw };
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
      { key: 'agent-capabilities', icon: <ApiOutlined />, label: '产品能力矩阵' },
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
  const [route, setRoute] = useState(parseRoute);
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

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (route.view === 'landing' && route.section && route.section !== 'top' && route.section !== 'showcase') {
      setTimeout(() => {
        const el = document.getElementById(route.section);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  }, [route]);

  useEffect(() => {
    if (route.view !== 'console' || !user || user.must_change_password) return;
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
  }, [route.view, user]);

  const navigateConsole = (key = 'overview', params = {}) => {
    if (params.scanId) setScanIdParam(params.scanId);
    window.location.hash = `#${key}`;
    setRoute({ view: 'console', section: null, page: HASH_ALIAS[key] || key });
  };

  const navigateLanding = (section = '') => {
    window.location.hash = section ? `#${section}` : '';
    setRoute({ view: 'landing', section: section || null, page: 'overview' });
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
      message.success('已登录 Axivow 控制面');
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
    const k = route.page;
    if (k === 'overview') {
      return <OverviewPage onNavigate={navigateConsole} refreshTick={refreshTick} sseConnected={sseConnected} />;
    }
    if (k === 'endpoints' || k === 'assets' || k === 'agent-capabilities') {
      return (
        <AiBomPage
          mode={k === 'agent-capabilities' ? 'capabilities' : k}
          user={user}
          refreshTick={refreshTick}
        />
      );
    }
    if (['runtime-alerts', 'shadow-dlp', 'executions'].includes(k)) {
      return <RuntimePage mode={k} user={user} refreshTick={refreshTick} />;
    }
    if (['scans', 'engines'].includes(k)) {
      return <ScanningPage mode={k} user={user} refreshTick={refreshTick} initialScanId={scanIdParam} />;
    }
    if (['policies', 'admissions', 'incidents'].includes(k)) {
      return <GovernancePage mode={k} user={user} refreshTick={refreshTick} />;
    }
    if (['audit', 'system'].includes(k)) {
      return <SystemPage mode={k} user={user} refreshTick={refreshTick} />;
    }
    return <OverviewPage onNavigate={navigateConsole} refreshTick={refreshTick} sseConnected={sseConnected} />;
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
      {route.view === 'landing' ? (
        <LandingPage onEnterConsole={navigateConsole} isAuthenticated={Boolean(user)} />
      ) : checking ? null : !user ? (
        <div className="login-shell">
          <div className="login-hero">
            <div>
              <div style={{ cursor: 'pointer' }} onClick={() => navigateLanding()}>
                <BrandLogo size={34} dark subtitle="AI Security Platform" />
              </div>
              <div
                className="mono"
                style={{ marginTop: 48, fontSize: 12, color: '#2fd4b5', letterSpacing: '0.08em' }}
              >
                ● AXIVOW // SELF-HOSTED AI SECURITY PLATFORM
              </div>
              <h1 style={{ fontSize: 38, fontWeight: 700, lineHeight: 1.2, margin: '18px 0 18px', color: '#ffffff' }}>
                让 AI 放手去做，
                <br />
                让风险止步于前。
              </h1>
              <p style={{ fontSize: 15, color: '#9fb0cd', maxWidth: 480, lineHeight: 1.7 }}>
                自托管企业级 AI Agent 安全治理平台：统一覆盖发现、检测、防护与治理四段闭环，用 OS 层证据建立行为归属，无证据不归因，默认 fail-closed。
              </p>
              <div style={{ marginTop: 22 }}>
                <button type="button" className="landing-ghost-btn" onClick={() => { window.location.href = '/#demo'; }}>
                  <HomeOutlined /> 返回产品展示页（#demo）
                </button>
              </div>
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
                  <div style={{ fontSize: 18, fontWeight: 700, color: '#0a1733' }}>登录 Axivow 控制台</div>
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
          <Sider width={232} theme="light" className="asgp-sider" breakpoint="lg" collapsedWidth={64}>
            <div className="asgp-brand" onClick={() => navigateConsole('overview')}>
              <BrandLogo size={28} subtitle="AI Security Console" />
            </div>
            <div className="asgp-menu-scroll">
              <Menu
                mode="inline"
                className="asgp-menu"
                selectedKeys={[route.page]}
                defaultOpenKeys={['group-aibom', 'group-runtime', 'group-scan', 'group-protect', 'group-system']}
                items={MENU_ITEMS}
                onClick={({ key }) => navigateConsole(key)}
              />
            </div>
            <div className="asgp-sider-footer">
              <div className="asgp-selfhosted-badge" style={{ justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="live-dot" /> 自托管控制面
                </span>
                <a
                  onClick={() => { window.location.href = '/#demo'; }}
                  style={{ fontSize: 11, color: '#3d3bf3', cursor: 'pointer' }}
                >
                  展示页
                </a>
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
                <Modal open closable={false} footer={null} title="首次登录必须修改初始口令">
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
