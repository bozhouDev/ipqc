#!/usr/bin/env bash
# =============================================================================
# IPQC 零编译高可用原子更新脚本（flock 防并发 + 磁盘守卫 + 基准探活 + 失败自动回滚）
# 用法：
#   sudo /opt/ipqc/bin/update-app.sh              # 拉取 app-latest
#   sudo /opt/ipqc/bin/update-app.sh app-a1b2c3d  # 拉取指定版本 tag
# =============================================================================
set -euo pipefail

REPO="${IPQC_REPO:-bozhouDev/ipqc}"
TAG="${1:-app-latest}"
APP_ROOT="${IPQC_ROOT:-/opt/ipqc}"
APP_ROOT="${APP_ROOT%/}"
APP_USER="${IPQC_USER:-ipqc}"
SERVICE_NAME="${IPQC_SERVICE:-ipqc}"
API_BASE="${IPQC_LOCAL_API:-http://127.0.0.1:3000}"
MIN_FREE_MB="${IPQC_MIN_FREE_MB:-500}"
KEEP_HISTORY=2

ASSET="ipqc-app-linux-x64.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
RELEASES_DIR="${APP_ROOT}/releases"
CURRENT_LINK="${APP_ROOT}/current"
DATA_DIR="${APP_ROOT}/data"
CACHE_DIR="${APP_ROOT}/cache"

if [ "$(id -u)" -ne 0 ]; then
  echo "[ERROR] 请以 root 或 sudo 运行本脚本" >&2
  exit 1
fi

# 1. 并发文件锁
LOCK_FILE="/run/ipqc-update-app.lock"
if [ ! -w /run ]; then
  LOCK_FILE="/tmp/ipqc-update-app.lock"
fi
exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  echo "[SKIP] 已有另一个 update-app.sh 实例正在运行，中止以避免竞争" >&2
  exit 1
fi

mkdir -p "${RELEASES_DIR}" "${CACHE_DIR}"

# 2. 磁盘余量检查（< 500MB 中止）
AVAIL_MB="$(df -Pm "${RELEASES_DIR}" | awk 'NR==2 {print $4}')"
if [ -z "${AVAIL_MB}" ] || [ "${AVAIL_MB}" -lt "${MIN_FREE_MB}" ]; then
  echo "[ERROR] 磁盘可用空间仅 ${AVAIL_MB:-0}MB（要求 >= ${MIN_FREE_MB}MB），中止部署" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d /tmp/ipqc-app-XXXXXX)"
cleanup() { rm -rf "${TMP_DIR}"; }
trap cleanup EXIT

echo "[1/6] 下载 ${TAG}/${ASSET} 与校验文件..."
curl --fail --silent --show-error --location \
  --retry 3 --retry-delay 5 --connect-timeout 15 --max-time 180 \
  -o "${TMP_DIR}/${ASSET}" "${BASE_URL}/${ASSET}"
curl --fail --silent --show-error --location \
  --retry 3 --retry-delay 5 --connect-timeout 15 --max-time 30 \
  -o "${TMP_DIR}/${ASSET}.sha256" "${BASE_URL}/${ASSET}.sha256"

echo "[2/6] 校验 SHA-256..."
(cd "${TMP_DIR}" && sha256sum -c "${ASSET}.sha256")

TS="$(date -u +%Y%m%d-%H%M%S)"
RELEASE_DIR="${RELEASES_DIR}/${TS}"
mkdir -p "${RELEASE_DIR}"

echo "[3/6] 解压至 ${RELEASE_DIR}..."
if ! tar -xzf "${TMP_DIR}/${ASSET}" -C "${RELEASE_DIR}"; then
  rm -rf "${RELEASE_DIR}"
  echo "[ERROR] 解压失败，中止部署" >&2
  exit 1
fi

if [ ! -f "${RELEASE_DIR}/server.js" ]; then
  echo "[ERROR] 发布包缺少 server.js，中止部署" >&2
  rm -rf "${RELEASE_DIR}"
  exit 1
fi

# 链接共享离线数据与缓存目录（与 IPQC_DATA_DIR / IPQC_CACHE_DIR 双重保险）
ln -sfn "${DATA_DIR}" "${RELEASE_DIR}/data"
ln -sfn "${CACHE_DIR}" "${RELEASE_DIR}/.cache"
chown -R "${APP_USER}:${APP_USER}" "${RELEASE_DIR}"

PREV_TARGET=""
if [ -L "${CURRENT_LINK}" ]; then
  PREV_TARGET="$(readlink -f "${CURRENT_LINK}" || true)"
fi

rollback() {
  echo "[ROLLBACK] 新版本健康或基准校验未通过，正在自动回滚..." >&2
  if [ -n "${PREV_TARGET}" ] && [ -d "${PREV_TARGET}" ]; then
    ln -sfn "${PREV_TARGET}" "${CURRENT_LINK}.rollback"
    mv -Tf "${CURRENT_LINK}.rollback" "${CURRENT_LINK}"
    systemctl restart "${SERVICE_NAME}" || true
    echo "[ROLLBACK] 已回滚至 ${PREV_TARGET}" >&2
  else
    echo "[ROLLBACK] 无历史版本可回滚，请排查 journalctl -u ${SERVICE_NAME} -n 50" >&2
  fi
  rm -rf "${RELEASE_DIR}"
  exit 1
}

echo "[4/6] 原子切换 ${CURRENT_LINK} -> ${RELEASE_DIR} 并重启 ${SERVICE_NAME}..."
ln -sfn "${RELEASE_DIR}" "${CURRENT_LINK}.next"
mv -Tf "${CURRENT_LINK}.next" "${CURRENT_LINK}"

if ! systemctl restart "${SERVICE_NAME}"; then
  rollback
fi

echo "[5/6] 执行版本与双标杆 IP 线上探活校验..."
HEALTHY=0
VERSION_JSON=""
for _ in $(seq 1 20); do
  if VERSION_JSON="$(curl -fsS --max-time 3 "${API_BASE}/api/version" 2>/dev/null)"; then
    if echo "${VERSION_JSON}" | grep -q '"name":"ipqc"'; then
      HEALTHY=1
      break
    fi
  fi
  sleep 1
done

if [ "${HEALTHY}" -ne 1 ]; then
  rollback
fi

# 若数据目录已有 manifest.json，强制核验离线索引加载 + 干净家宽(>=90) + Tor(<=30)
HAS_DATA=0
if [ -s "${DATA_DIR}/manifest.json" ]; then
  HAS_DATA=1
fi

if [ "${HAS_DATA}" -eq 1 ]; then
  CLEAN_JSON="$(curl -fsS --max-time 5 "${API_BASE}/api/ip/73.158.20.5?offline=1" 2>/dev/null || true)"
  TOR_JSON="$(curl -fsS --max-time 5 "${API_BASE}/api/ip/204.8.96.141?offline=1" 2>/dev/null || true)"
  if [ -z "${CLEAN_JSON}" ] || [ -z "${TOR_JSON}" ]; then
    rollback
  fi
  if ! node -e '
    const ver = JSON.parse(process.argv[1]);
    const clean = JSON.parse(process.argv[2]);
    const tor = JSON.parse(process.argv[3]);
    if (!ver?.datasets?.loaded) throw new Error("datasets.loaded is false");
    if (typeof clean?.score?.value !== "number" || clean.score.value < 90) {
      throw new Error(`73.158.20.5 score invalid: ${clean?.score?.value}`);
    }
    if (typeof tor?.score?.value !== "number" || tor.score.value > 30) {
      throw new Error(`204.8.96.141 Tor score invalid: ${tor?.score?.value}`);
    }
    console.log(`  ✓ 双标杆校验通过: commit=${ver.commit.slice(0,7)}, 73.158.20.5=${clean.score.value}, 204.8.96.141=${tor.score.value}`);
  ' "${VERSION_JSON}" "${CLEAN_JSON}" "${TOR_JSON}"; then
    rollback
  fi
else
  echo "  ✓ /api/version 通过（尚未拉取离线数据集）: ${VERSION_JSON}"
fi

echo "[6/6] 清理旧版本（保留当前版本 + 最近 ${KEEP_HISTORY} 个历史版本）..."
ACTIVE_DIR="$(readlink -f "${CURRENT_LINK}")"
KEPT=0
while IFS= read -r dir; do
  [ -z "${dir}" ] && continue
  FULL_DIR="${RELEASES_DIR}/${dir}"
  if [ "${FULL_DIR}" = "${ACTIVE_DIR}" ]; then
    continue
  fi
  KEPT=$((KEPT + 1))
  if [ "${KEPT}" -gt "${KEEP_HISTORY}" ]; then
    echo "  - 删除过期版本 ${FULL_DIR}"
    rm -rf "${FULL_DIR}"
  fi
done < <(ls -1t "${RELEASES_DIR}" 2>/dev/null || true)

echo "✅ IPQC 应用已安全更新至 ${RELEASE_DIR}"
