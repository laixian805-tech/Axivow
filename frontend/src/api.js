export class UnauthenticatedError extends Error {
  constructor(message = '会话已失效，请重新登录。') {
    super(message);
    this.name = 'UnauthenticatedError';
  }
}

export async function apiRequest(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers,
    body:
      options.body && typeof options.body === 'object' && !(options.body instanceof FormData)
        ? JSON.stringify(options.body)
        : options.body,
  });
  if (res.status === 401) {
    throw new UnauthenticatedError();
  }
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errText =
      typeof payload.error === 'object' && payload.error !== null
        ? payload.error.code || JSON.stringify(payload.error)
        : payload.error;
    const err = new Error(errText || `请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return payload;
}

export function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function relativeTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec} 秒前`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

export const SEVERITY_META = {
  critical: { label: '严重', color: '#e5484d', bg: '#fdecec', text: '#c73a3a' },
  high: { label: '高危', color: '#f29a38', bg: '#fff4df', text: '#b86e0c' },
  medium: { label: '中危', color: '#e8c547', bg: '#fef9e6', text: '#997404' },
  low: { label: '低危', color: '#3d7bfd', bg: '#e9f0ff', text: '#285bd4' },
  info: { label: '提示', color: '#8a97ad', bg: '#eef2f7', text: '#5b6b84' },
};

export const STAGE_META = {
  shadow: { label: '影子（只记录）', color: 'gold' },
  canary: { label: '灰度（限定范围）', color: 'blue' },
  full: { label: '全量生效', color: 'green' },
};

export const ACTION_META = {
  block: { label: '拦截 Block', color: 'error' },
  confirm: { label: '审批 Confirm', color: 'warning' },
  audit: { label: '观察 Audit', color: 'processing' },
  allow: { label: '放行 Allow', color: 'success' },
  deny: { label: '拒绝 Deny', color: 'error' },
  ask: { label: '确认 Ask', color: 'warning' },
  not_applicable: { label: '仅记录', color: 'default' },
};

export function shortHash(val, len = 12) {
  if (!val) return '—';
  const s = String(val);
  return s.length > len ? `${s.slice(0, len)}…` : s;
}
