#!/usr/bin/env bash
# 单机自托管一键启动脚本（Docker Compose）。
# 数据库仅运行在 Compose internal 网络内，不映射宿主机端口；
# 控制面与控制台默认仅绑定 127.0.0.1:${ASGP_WEB_PORT:-8081}。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker not installed. Install Docker Engine + Compose v2 first." >&2
  exit 1
fi

if [ ! -f ".env.compose" ]; then
  ADMIN_PW="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
  PG_PW="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
  umask 077
  cat > .env.compose <<EOF
FUSION_ADMIN_PASSWORD=${ADMIN_PW}
POSTGRES_PASSWORD=${PG_PW}
ASGP_FORCE_FIRST_LOGIN_PASSWORD_CHANGE=1
ASGP_WEB_PORT=8081
EOF
  chmod 600 .env.compose
  echo "已生成受限权限配置文件 .env.compose（0600）。首次登录管理员账号 admin 需立即修改初始口令。"
fi

docker compose --env-file .env.compose up -d --build
echo "ASGP 控制面与控制台已启动：http://127.0.0.1:$(grep '^ASGP_WEB_PORT=' .env.compose | cut -d= -f2 || echo 8081)/"
