#!/usr/bin/env bash
# =============================================================================
# 受限 SSH 强制命令入口（供 GitHub Actions 自动部署调用）
# 仅允许传入合法的 Release Tag（app-latest 或 app-<hex-sha>），拒绝任意其他命令。
# =============================================================================
set -euo pipefail

TAG="${SSH_ORIGINAL_COMMAND:-app-latest}"
# 去掉首尾空白
TAG="${TAG#"${TAG%%[![:space:]]*}"}"
TAG="${TAG%"${TAG##*[![:space:]]}"}"

if [[ ! "${TAG}" =~ ^(app-latest|app-[0-9a-f]{7,40})$ ]]; then
  echo "[ERROR] Refused invalid release tag: ${TAG}" >&2
  exit 1
fi

exec /opt/ipqc/bin/update-app.sh "${TAG}"
