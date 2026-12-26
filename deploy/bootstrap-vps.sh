#!/usr/bin/env bash
# =============================================================================
# IPQC 低内存 EL9 VPS（CentOS Stream 9 / Rocky 9 / Alma 9）幂等初始化脚本
#
# 安全红线：
# - 绝不触碰 443 端口、不安装 SSL 证书、不改动本机既有 443 服务任何配置或进程；
# - 仅安装 Node.js 22 LTS、systemd 单元、Nginx 80 端口站点配置与每日离线数据定时更新。
# =============================================================================
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "[ERROR] 请以 root 或 sudo 运行本脚本" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="/opt/ipqc"
APP_USER="ipqc"
NGINX_CONF_DST="/etc/nginx/conf.d/ipqc.conf"
SYSTEMD_DST="/etc/systemd/system/ipqc.service"
CRON_DST="/etc/cron.d/ipqc-datasets"

echo "=== IPQC VPS Bootstrap (EL9 / x86_64) ==="

# 1. 检查/安装基础工具与 Node.js 22 LTS
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' || echo 0)"
  if [ "${NODE_MAJOR}" -ge 22 ] && node -e 'require("node:sqlite")' >/dev/null 2>&1; then
    echo "[1/6] 已检测到 Node.js $(node -v)，跳过安装"
    NEED_NODE=0
  fi
fi

if [ "${NEED_NODE}" -eq 1 ]; then
  echo "[1/6] 正在通过 NodeSource 安装 Node.js 22 LTS..."
  dnf install -y curl tar gzip ca-certificates util-linux
  curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
  dnf install -y nodejs
  echo "  ✓ 已安装 Node.js $(node -v)"
fi

if ! node -e 'require("node:sqlite")' >/dev/null 2>&1; then
  echo "[ERROR] 离线定位对照要求含 node:sqlite 的 Node.js 22.13 或更高版本" >&2
  exit 1
fi

# 2. 创建低权限系统用户 ipqc
if id "${APP_USER}" >/dev/null 2>&1; then
  echo "[2/6] 系统用户 ${APP_USER} 已存在，跳过"
else
  echo "[2/6] 创建系统用户 ${APP_USER}..."
  useradd --system --home-dir "${APP_ROOT}" --shell /sbin/nologin "${APP_USER}"
fi

# 3. 创建持久化目录与默认 .env
echo "[3/6] 初始化 ${APP_ROOT}/{releases,data-releases,cache,bin} 与默认 .env..."
mkdir -p "${APP_ROOT}/releases" "${APP_ROOT}/data-releases" "${APP_ROOT}/cache" "${APP_ROOT}/bin"

# 首次初始化若尚无 /opt/ipqc/data 软链，建立空目录软链占位以配合 systemd ReadWritePaths
if [ ! -e "${APP_ROOT}/data" ] && [ ! -L "${APP_ROOT}/data" ]; then
  mkdir -p "${APP_ROOT}/data-releases/init"
  ln -sfn "${APP_ROOT}/data-releases/init" "${APP_ROOT}/data"
fi

install -m 0755 "${SCRIPT_DIR}/update-app.sh" "${APP_ROOT}/bin/update-app.sh"
install -m 0755 "${SCRIPT_DIR}/update-data.sh" "${APP_ROOT}/bin/update-data.sh"

if [ ! -f "${APP_ROOT}/.env" ]; then
  SESSION_SECRET="$(openssl rand -hex 32 2>/dev/null || node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
  cat > "${APP_ROOT}/.env" <<EOF
# IPQC 生产运行环境变量（由 bootstrap-vps.sh 初始化，可按需编辑）
NEXT_PUBLIC_BASE_URL=https://ipqc.cc
IPQC_DATA_DIR=/opt/ipqc/data
IPQC_CACHE_DIR=/opt/ipqc/cache
IPQC_SESSION_SECRET=${SESSION_SECRET}

# 可选：外接 Postgres（留空默认使用低内存 LRU + /opt/ipqc/cache/ipqc-store.json）
DATABASE_URL=
EOF
  chmod 0600 "${APP_ROOT}/.env"
  echo "  ✓ 已生成 ${APP_ROOT}/.env（含随机 IPQC_SESSION_SECRET）"
else
  echo "  ✓ 保留已有 ${APP_ROOT}/.env"
fi

chown -R "${APP_USER}:${APP_USER}" "${APP_ROOT}"

# 4. 安装 systemd 服务
echo "[4/6] 安装 systemd 服务 ${SYSTEMD_DST}..."
install -m 0644 "${SCRIPT_DIR}/ipqc.service" "${SYSTEMD_DST}"
systemctl daemon-reload
systemctl enable ipqc

# 5. 安装 Nginx 80 端口配置（严禁触碰 443）
echo "[5/6] 安装 Nginx 80 端口反代配置 ${NGINX_CONF_DST}..."
if grep -qE 'listen[^;]*443' "${SCRIPT_DIR}/nginx-ipqc.conf"; then
  echo "[ERROR] 安全校验失败：nginx-ipqc.conf 中不得出现 443 监听！" >&2
  exit 1
fi
mkdir -p /etc/nginx/conf.d
install -m 0644 "${SCRIPT_DIR}/nginx-ipqc.conf" "${NGINX_CONF_DST}"

if command -v nginx >/dev/null 2>&1; then
  nginx -t
  if systemctl is-active --quiet nginx; then
    systemctl reload nginx
    echo "  ✓ nginx -t 通过并已平滑 reload"
  else
    echo "  [WARN] nginx 当前未运行，配置已校验通过，请手动确认 nginx 状态"
  fi
else
  echo "  [WARN] 未检测到 nginx 命令，已仅写入 ${NGINX_CONF_DST}"
fi

# 6. 配置每日定时拉取离线数据集（UTC 02:30 = 北京时间 10:30，错开 GitHub Actions 02:00 构建）
echo "[6/6] 写入每日定时更新任务 ${CRON_DST}..."
cat > "${CRON_DST}" <<'EOF'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# 每日 UTC 02:30 拉取最新离线数据集并原子热切换（不重启服务；脚本内置 flock -n 防并发）
30 2 * * * root /opt/ipqc/bin/update-data.sh >> /var/log/ipqc-datasets.log 2>&1
EOF
chmod 0644 "${CRON_DST}"

echo ""
echo "✅ VPS 初始化完成！下一步执行首次拉取与启动："
echo "   sudo /opt/ipqc/bin/update-data.sh"
echo "   sudo /opt/ipqc/bin/update-app.sh"
echo "   curl -s http://127.0.0.1:3000/api/version"
