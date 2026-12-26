#!/usr/bin/env bash
# =============================================================================
# IPQC 离线数据集高可用原子更新脚本（版本目录 + 原子软链 + 预校验 + 线上探活 + 自动回滚）
#
# 安全保障：
# 1. flock -n 文件锁防 cron/手工并发竞争；
# 2. 磁盘余量检查（< 500MB 直接中止不动线上）；
# 3. SHA-256 强制校验 + 切换前校验 manifest.json 与全部核心二进制魔数/长度；
# 4. 整目录原子切换 /opt/ipqc/data -> /opt/ipqc/data-releases/<ts>（零撕裂窗口）；
# 5. 若 ipqc.service 正在运行，立即探活 /api/version?reload=1、/api/ip/73.158.20.5?offline=1 与 /api/ip/129.250.35.250?offline=1，
#    任意一项失败立刻把软链原子回滚至上一版本并复验，绝不搞挂线上！
# =============================================================================
set -euo pipefail

REPO="${IPQC_REPO:-bozhouDev/ipqc}"
TAG="${1:-datasets-latest}"
APP_ROOT="${IPQC_ROOT:-/opt/ipqc}"
APP_ROOT="${APP_ROOT%/}"
APP_USER="${IPQC_USER:-ipqc}"
SERVICE_NAME="${IPQC_SERVICE:-ipqc}"
DATA_LINK="${IPQC_DATA_DIR:-${APP_ROOT}/data}"
DATA_LINK="${DATA_LINK%/}"
RELEASES_DIR="${APP_ROOT}/data-releases"
API_BASE="${IPQC_LOCAL_API:-http://127.0.0.1:3000}"
MIN_FREE_MB="${IPQC_MIN_FREE_MB:-500}"
KEEP_HISTORY=2

ASSET="ipqc-data-latest.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

# 1. 并发文件锁
LOCK_FILE="/run/ipqc-update-data.lock"
if [ ! -w /run ]; then
  LOCK_FILE="/tmp/ipqc-update-data.lock"
fi
exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  echo "[SKIP] 已有另一个 update-data.sh 实例正在运行，跳过本次执行"
  exit 0
fi

mkdir -p "${APP_ROOT}" "${RELEASES_DIR}"

# 2. 磁盘空间护栏（< 500MB 立即中止）
AVAIL_MB="$(df -Pm "${RELEASES_DIR}" | awk 'NR==2 {print $4}')"
if [ -z "${AVAIL_MB}" ] || [ "${AVAIL_MB}" -lt "${MIN_FREE_MB}" ]; then
  echo "[ERROR] 磁盘可用空间仅 ${AVAIL_MB:-0}MB（要求 >= ${MIN_FREE_MB}MB），中止更新以防磁盘打满" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d /tmp/ipqc-data-dl-XXXXXX)"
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

echo "[3/6] 解压至独立版本目录 ${RELEASE_DIR}..."
if ! tar -xzf "${TMP_DIR}/${ASSET}" -C "${RELEASE_DIR}"; then
  rm -rf "${RELEASE_DIR}"
  echo "[ERROR] 解压失败，已清理损坏目录，线上数据未受影响" >&2
  exit 1
fi

echo "[4/6] 切换前离线完整性与二进制魔数预校验..."
for f in manifest.json geo-v4.bin risk-v4.bin asn-v4.bin reg-v4.bin cloud-v4.bin asn-meta.json geo-strings.json; do
  if [ ! -s "${RELEASE_DIR}/${f}" ]; then
    echo "[ERROR] 缺少或为空的核心文件: ${f}，放弃切换" >&2
    rm -rf "${RELEASE_DIR}"
    exit 1
  fi
done

EXPECTED_BUILT_AT=""
if command -v node >/dev/null 2>&1; then
  if ! EXPECTED_BUILT_AT="$(node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const dir = process.argv[1];
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    if (!m.builtAt || !m.sources || typeof m.sources !== "object") {
      throw new Error("manifest.json invalid");
    }
    function checkRangeV4(file) {
      const b = fs.readFileSync(path.join(dir, file));
      if (b.byteLength < 16 || b.toString("ascii", 0, 4) !== "IPQ4") {
        throw new Error(file + " bad magic");
      }
      const count = b.readUInt32LE(8);
      if (count === 0 || b.byteLength < 16 + count * 12) {
        throw new Error(file + " truncated or empty");
      }
    }
    function checkRiskV4(file) {
      const b = fs.readFileSync(path.join(dir, file));
      if (b.byteLength < 24 || b.toString("ascii", 0, 4) !== "IPQR") {
        throw new Error(file + " bad magic");
      }
      const ipCount = b.readUInt32LE(8);
      const net24Count = b.readUInt32LE(12);
      const blocklistDeCount = b.readUInt32LE(16);
      const offFlags = 24 + ipCount * 4;
      const offNetKeys = (offFlags + ipCount + 3) & ~3;
      const offNetCountsEnd = offNetKeys + net24Count * 4 + net24Count * 2;
      const offBlocklistDe = (offNetCountsEnd + 3) & ~3;
      const expected = blocklistDeCount > 0 ? offBlocklistDe + blocklistDeCount * 4 : offNetCountsEnd;
      if (ipCount === 0 || b.byteLength < expected) {
        throw new Error(file + " truncated or empty");
      }
    }
    function checkRangeV6Compat(file, allowLegacyIpq6) {
      const fullPath = path.join(dir, file);
      if (!fs.existsSync(fullPath)) return;
      const b = fs.readFileSync(fullPath);
      if (b.byteLength >= 5 && b.toString("ascii", 0, 5) === "IPQ6F") {
        if (b.byteLength < 24 || b.readUInt32LE(8) !== 1) {
          throw new Error(file + " bad IPQ6F header");
        }
        const count = b.readUInt32LE(12);
        if (b.byteLength < 24 + count * 36) {
          throw new Error(file + " IPQ6F truncated");
        }
        return;
      }
      if (allowLegacyIpq6 && b.byteLength >= 16 && b.toString("ascii", 0, 4) === "IPQ6") {
        const count = b.readUInt32LE(8);
        if (b.byteLength < 16 + count * 20) {
          throw new Error(file + " IPQ6 truncated");
        }
        return;
      }
      throw new Error(file + " bad IPv6 index magic");
    }
    if (m.version >= 3) {
      const { DatabaseSync } = require("node:sqlite");
      if (!fs.statSync(path.join(dir, "REFERENCE-LICENSES.txt")).size) throw new Error("Missing reference notices");
      function checkReference(filename, tables) {
        const db = new DatabaseSync(path.join(dir, filename), {readOnly: true});
        try {
          db.exec("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
          if (db.prepare("PRAGMA user_version").get().user_version !== 1 ||
              db.prepare("PRAGMA quick_check").get().quick_check !== "ok") {
            throw new Error("Invalid reference index: " + filename);
          }
          for (const [name, key] of tables) {
            const source = m.sources[key];
            const counts = db.prepare("SELECT v4, v6 FROM counts WHERE name = ?").get(name);
            if (source?.usage !== "reference" || !counts?.v4 || !counts.v6 ||
                counts.v4 + counts.v6 !== source.records) {
              throw new Error("Reference record count mismatch: " + key);
            }
          }
        } finally { db.close(); }
      }
      for (const key of ["maxmind-geolite2", "iplocate-country", "iplocate-asn"]) {
        if (Boolean(m.sources[key]) === Boolean(m.unavailableReferences?.includes(key))) {
          throw new Error("Missing or conflicting reference status for " + key);
        }
      }
      if (m.sources["maxmind-geolite2"]) {
        checkReference("geolite2-reference.sqlite", [["locations", "maxmind-geolite2"]]);
      }
      if (m.sources["iplocate-country"] || m.sources["iplocate-asn"]) {
        checkReference("iplocate-reference.sqlite", [["locations", "iplocate-country"], ["networks", "iplocate-asn"]]);
      }
    }
    checkRangeV4("asn-v4.bin");
    checkRangeV4("geo-v4.bin");
    checkRangeV4("reg-v4.bin");
    checkRangeV4("cloud-v4.bin");
    checkRiskV4("risk-v4.bin");
    checkRangeV6Compat("cloud-v6.bin", true);
    checkRangeV6Compat("drop-v6.bin", false);
    checkRangeV6Compat("risk-v6.bin", false);
    const asnMeta = JSON.parse(fs.readFileSync(path.join(dir, "asn-meta.json"), "utf8"));
    const metaEntries = Object.values(asnMeta);
    if (metaEntries.length === 0) throw new Error("asn-meta.json empty");
    let catCount = 0;
    let rCount = 0;
    for (const entry of metaEntries) {
      if (typeof entry?.cat === "string" && entry.cat.length > 0) catCount++;
      if (typeof entry?.r === "string" && entry.r.length > 0) rCount++;
    }
    const catRatio = catCount / metaEntries.length;
    const rRatio = rCount / metaEntries.length;
    if (catRatio < 0.7) {
      throw new Error(`asn-meta.json cat coverage too low: ${(catRatio * 100).toFixed(2)}%`);
    }
    if (rRatio < 0.5) {
      throw new Error(`asn-meta.json r coverage too low: ${(rRatio * 100).toFixed(2)}%`);
    }
    if (asnMeta["2914"]?.r !== "tier1_transit") {
      throw new Error(`asn-meta.json missing tier1_transit for AS2914: ${asnMeta["2914"]?.r}`);
    }
    if (asnMeta["9506"]?.r !== "access_provider") {
      throw new Error(`asn-meta.json missing access_provider for AS9506: ${asnMeta["9506"]?.r}`);
    }
    const gs = JSON.parse(fs.readFileSync(path.join(dir, "geo-strings.json"), "utf8"));
    if (!Array.isArray(gs) || gs.length === 0) throw new Error("geo-strings.json empty");

    // 可选 BGP 观测邻接包校验（存在时强制校验 IPQB 魔数、长度、哨兵与元数据；缺失时安全降级）
    const bgpBinPath = path.join(dir, "bgp-adj.bin");
    if (fs.existsSync(bgpBinPath)) {
      const bb = fs.readFileSync(bgpBinPath);
      if (bb.byteLength < 32 || bb.byteLength > 5 * 1024 * 1024 || bb.toString("ascii", 0, 4) !== "IPQB") {
        throw new Error(`bgp-adj.bin bad magic or size (${bb.byteLength} bytes)`);
      }
      const version = bb.readUInt32LE(4);
      const originCount = bb.readUInt32LE(8);
      const nbTotal = bb.readUInt32LE(12);
      const shTotal = bb.readUInt32LE(16);
      const blockSize = bb.readUInt32LE(20);
      if (version !== 1 || blockSize !== 16 || originCount === 0) {
        throw new Error(`bgp-adj.bin invalid header (v=${version}, block=${blockSize}, origins=${originCount})`);
      }
      const blockCount = Math.ceil(originCount / 16) + 1;
      const offNbBlock = 32 + originCount * 4;
      const offShBlock = offNbBlock + blockCount * 4;
      const offNbAsns = offShBlock + blockCount * 4;
      const offNbPaths = offNbAsns + nbTotal * 4;
      const offShAsns = offNbPaths + nbTotal * 4;
      const offCounts = offShAsns + shTotal * 4;
      const offShViaIdx = offCounts + originCount;
      const expectedMin = offShViaIdx + shTotal;
      if (bb.byteLength < expectedMin) {
        throw new Error(`bgp-adj.bin truncated (${bb.byteLength} < ${expectedMin})`);
      }
      const ab = bb.buffer.slice(bb.byteOffset, bb.byteOffset + bb.byteLength);
      const nbBlk = new Uint32Array(ab, offNbBlock, blockCount);
      const shBlk = new Uint32Array(ab, offShBlock, blockCount);
      if (nbBlk[blockCount - 1] !== nbTotal || shBlk[blockCount - 1] !== shTotal) {
        throw new Error("bgp-adj.bin corrupted CSR sentinel");
      }
      const bgpMetaPath = path.join(dir, "bgp-meta.json");
      if (fs.existsSync(bgpMetaPath)) {
        const bm = JSON.parse(fs.readFileSync(bgpMetaPath, "utf8"));
        if (!bm || (bm.scope !== "origin_asn" && bm.scope !== "prefix") || !Array.isArray(bm.collectors) || typeof bm.snapshotDate !== "string") {
          throw new Error("bgp-meta.json invalid");
        }
      }
    }
    process.stdout.write(m.builtAt);
  ' "${RELEASE_DIR}")"; then
    echo "[ERROR] 预校验未通过，放弃切换并清理 ${RELEASE_DIR}" >&2
    rm -rf "${RELEASE_DIR}"
    exit 1
  fi
  echo "  ✓ 预校验通过: builtAt=${EXPECTED_BUILT_AT}"
fi

if [ "$(id -u)" -eq 0 ] && id "${APP_USER}" >/dev/null 2>&1; then
  chown -R "${APP_USER}:${APP_USER}" "${RELEASE_DIR}"
fi

# 兼容迁移：若旧的 ${DATA_LINK} 是实体目录而非软链，先迁入 data-releases 作为回滚基线
PREV_TARGET=""
if [ -L "${DATA_LINK}" ]; then
  PREV_TARGET="$(readlink -f "${DATA_LINK}" || true)"
elif [ -d "${DATA_LINK}" ]; then
  LEGACY_DIR="${RELEASES_DIR}/legacy-${TS}"
  mv "${DATA_LINK}" "${LEGACY_DIR}"
  PREV_TARGET="${LEGACY_DIR}"
fi

rollback_data() {
  echo "[ROLLBACK] 在线探活未通过，正在原子回滚 ${DATA_LINK}..." >&2
  if [ -n "${PREV_TARGET}" ] && [ -d "${PREV_TARGET}" ]; then
    ln -sfn "${PREV_TARGET}" "${DATA_LINK}.rollback"
    mv -Tf "${DATA_LINK}.rollback" "${DATA_LINK}"
    curl -fsS --max-time 5 "${API_BASE}/api/version?reload=1" >/dev/null 2>&1 || true
    echo "[ROLLBACK] 已回滚至 ${PREV_TARGET}" >&2
  else
    echo "[ROLLBACK] 无旧版数据目录可回滚，请人工核查" >&2
  fi
  rm -rf "${RELEASE_DIR}"
  exit 1
}

echo "[5/6] 原子切换软链 ${DATA_LINK} -> ${RELEASE_DIR}..."
ln -sfn "${RELEASE_DIR}" "${DATA_LINK}.next"
mv -Tf "${DATA_LINK}.next" "${DATA_LINK}"

# 若服务正在运行，主动触发热重载并做双重探活验证
SERVICE_RUNNING=0
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "${SERVICE_NAME}"; then
  SERVICE_RUNNING=1
elif curl -fsS --max-time 2 "${API_BASE}/api/version" >/dev/null 2>&1; then
  SERVICE_RUNNING=1
fi

if [ "${SERVICE_RUNNING}" -eq 1 ]; then
  echo "  - 服务运行中，执行线上热重载探活..."
  VER_JSON="$(curl -fsS --max-time 10 "${API_BASE}/api/version?reload=1" 2>/dev/null || true)"
  IP_JSON="$(curl -fsS --max-time 10 "${API_BASE}/api/ip/73.158.20.5?offline=1" 2>/dev/null || true)"
  BACKBONE_JSON="$(curl -fsS --max-time 10 "${API_BASE}/api/ip/129.250.35.250?offline=1" 2>/dev/null || true)"

  systemctl_mem_mb=""
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "${SERVICE_NAME}"; then
    mem_bytes="$(systemctl show "${SERVICE_NAME}" -p MemoryCurrent --value 2>/dev/null || true)"
    if [[ "${mem_bytes}" =~ ^[0-9]+$ ]] && [ "${mem_bytes}" -gt 0 ]; then
      systemctl_mem_mb="$(( (mem_bytes + 1048575) / 1048576 ))"
    fi
  fi
  if [ -z "${systemctl_mem_mb}" ] && command -v pgrep >/dev/null 2>&1; then
    pid="$(pgrep -f "${APP_ROOT}/current/server.js" | head -n 1 || true)"
    if [ -n "${pid}" ] && command -v ps >/dev/null 2>&1; then
      rss_kb="$(ps -o rss= -p "${pid}" 2>/dev/null | tr -d ' ' || true)"
      if [[ "${rss_kb}" =~ ^[0-9]+$ ]] && [ "${rss_kb}" -gt 0 ]; then
        systemctl_mem_mb="$(( (rss_kb + 1023) / 1024 ))"
      fi
    fi
  fi
  if [ -n "${systemctl_mem_mb}" ]; then
    echo "  - 热重载后服务内存观察: ${systemctl_mem_mb}MB (MemoryHigh=360M / MemoryMax=440M)"
    if [ "${systemctl_mem_mb}" -gt 420 ]; then
      echo "[ROLLBACK] 热重载后内存 ${systemctl_mem_mb}MB 逼近 MemoryMax=440M，触发回滚保护" >&2
      rollback_data
    fi
  fi

  if [ -z "${VER_JSON}" ] || [ -z "${IP_JSON}" ] || [ -z "${BACKBONE_JSON}" ]; then
    rollback_data
  fi

  if command -v node >/dev/null 2>&1; then
    if ! node -e '
      const ver = JSON.parse(process.argv[1]);
      const rep = JSON.parse(process.argv[2]);
      const backbone = JSON.parse(process.argv[3]);
      const expectedBuiltAt = process.argv[4];
      const manifest = JSON.parse(require("node:fs").readFileSync(process.argv[5], "utf8"));
      if (!ver?.datasets?.loaded) throw new Error("datasets.loaded is false");
      if (manifest.version >= 3 && ver.datasets.unavailableReferences?.some(k => manifest.sources[k])) {
        throw new Error("Reference lookup unavailable");
      }
      if (manifest.version >= 3 && manifest.sources["maxmind-geolite2"] && !rep?.geo?.references?.some(r => r.source === "MaxMind GeoLite2" && r.countryCode)) {
        throw new Error("GeoLite2 post-reload check failed");
      }
      if (manifest.sources["iplocate-country"] && !rep?.geo?.references?.some(r => r.source === "IPLocate" && r.countryCode)) {
        throw new Error("IPLocate post-reload check failed");
      }
      if (expectedBuiltAt && ver.datasets.builtAt !== expectedBuiltAt) {
        throw new Error(`builtAt mismatch: got ${ver.datasets.builtAt}, expected ${expectedBuiltAt}`);
      }
      // 数据包加载完整性校验：仅核验 ASN 映射与有效评分输出，与具体 ipType / 评分阈值解耦
      if (
        rep?.asn?.asn !== 7922 ||
        rep?.score?.value === null ||
        typeof rep?.score?.value !== "number"
      ) {
        throw new Error(
          `dataset integrity check failed for 73.158.20.5: asn=${rep?.asn?.asn}, score=${rep?.score?.value}, ipType=${rep?.ipType}`
        );
      }
      if (
        backbone?.asn?.asn !== 2914 ||
        backbone?.score?.value === null ||
        typeof backbone?.score?.value !== "number"
      ) {
        throw new Error(
          `backbone probe failed for 129.250.35.250: asn=${backbone?.asn?.asn}, role=${backbone?.asn?.networkRole}, ipType=${backbone?.ipType}, score=${backbone?.score?.value}`
        );
      }
      console.log(
        `  ✓ 线上热重载探活通过: builtAt=${ver.datasets.builtAt}, 73.158.20.5=AS${rep.asn.asn}/${rep.score.value}分(${rep.ipType}), 129.250.35.250=AS${backbone.asn.asn}/${backbone.score.value}分(${backbone.ipType})`
      );
    ' "${VER_JSON}" "${IP_JSON}" "${BACKBONE_JSON}" "${EXPECTED_BUILT_AT}" "${RELEASE_DIR}/manifest.json"; then
      rollback_data
    fi
  else
    if ! echo "${VER_JSON}" | grep -q '"loaded":true'; then
      rollback_data
    fi
  fi
else
  echo "  - 服务尚未启动（首次初始化），跳过在线探活"
fi

echo "[6/6] 清理历史数据版本（保留当前版本 + 最近 ${KEEP_HISTORY} 个历史版本）..."
ACTIVE_DIR="$(readlink -f "${DATA_LINK}")"
KEPT=0
while IFS= read -r dir; do
  [ -z "${dir}" ] && continue
  FULL_DIR="${RELEASES_DIR}/${dir}"
  if [ "${FULL_DIR}" = "${ACTIVE_DIR}" ]; then
    continue
  fi
  KEPT=$((KEPT + 1))
  if [ "${KEPT}" -gt "${KEEP_HISTORY}" ]; then
    echo "  - 删除过期数据版本 ${FULL_DIR}"
    rm -rf "${FULL_DIR}"
  fi
done < <(ls -1t "${RELEASES_DIR}" 2>/dev/null || true)

echo "✅ 离线数据集已原子热切换至 ${RELEASE_DIR}（零重启、零中断）"
