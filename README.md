# IPQC · 中文 IP 纯净度检测与网络环境质检站（ipqc.cc）

> **算法全公开 · 免人机验证 · 评分客观透明 · 不做商业调分**  
> 打开即出结论：这个 IP 干不干净、属于家宽还是机房、同网段邻居是否被污染、各大 AI 平台在网络层面的真实响应、以及网页与终端是否走了同一个出口。

---

## 核心特性

- **全透明公开评分算法（`v1.3`）**：
  - 从 100 分起扣并叠加硬上限（Hard Cap），`/methodology` 页面与核心引擎 [`src/lib/scoring/rules-metadata.ts`](src/lib/scoring/rules-metadata.ts) 共享单一真源，每一分加扣都附带明确中文理由与数据源。
  - 严格防止「欢乐表」：Tor 出口封顶 `≤ 30`、极高危黑名单（`IPsum ≥ 8` / Spamhaus DROP）封顶 `≤ 25`、商业 VPN 出口封顶 `≤ 58`、高频公共 VPS 机房段封顶 `≤ 78`；同时对 Apple iCloud Private Relay、公共 Anycast 基础设施、以及住宅宽带单家邮件 DNSBL 误报执行合理豁免。
  - 证据不足时绝不强行给分，避免把「查不到」包装成 100 分安全。
- **15 路 100% 合规免费数据源 + 紧凑二进制内存索引**：
  - 通过 [`scripts/build-datasets.mjs`](scripts/build-datasets.mjs) 流式构建为排序 `Uint32Array` / `BigUint64Array` 紧凑二进制索引（二进制文件约 100MB，整应用含 Node 22 实测常驻内存约 280MB，查询延迟 `< 0.1ms`），支持基于 `manifest.json` 变更的零停机原子热重载。
  - 结合构建期自研 **ASN 污染密度指数** + **Cloudflare DoH 5 源实时 DNSBL** + **双库离线地理 + `ipwho.is` 交叉校验**，彻底规避 `ip-api.com` / `ipapi.is` 等非商用或禁止对外查询的条款雷区。
- **三阶段零假象流式浏览器探针**：
  - 首屏极速出公网 IP 与离线分，严禁闪现 `127.0.0.1` 或提前报喜；AI 平台（`/claude`、`/chatgpt`、`/gemini`）严格使用 `地区可访问 / IP 有风险 / 地区不支持 / 测不到` 四档标签，不写「能用」、不教绕过。
  - 完整覆盖纯域名双栈出口、多站分流对照（含国内出口与国内直连 IPv6）、国内外 STUN WebRTC 对比、浏览器端 DNS 泄露与本地历史前后对比。
- **网页 vs 终端 `curl` 出口联动 & 隐私安全分享**：
  - `/cli` 生成 2 分钟有效只读口令 `curl -s "https://ipqc.cc/cli?t=xxxx"`，实时比对浏览器与终端访问本站的出口 IP，另附本机透明直测 `api.anthropic.com` 状态码命令（绝无 `curl | bash`）。
  - 支持 `curl -s "https://ipqc.cc/?ip=45.76.1.1"` 终端纯文本质检与 `curl -s "https://ipqc.cc/?format=md"` 一键输出 NodeSeek 风格 Markdown 评测卡。
  - 导出高清质检图与 Markdown 默认强制脱敏主 IP 与第二公网 IP（WebRTC），杜绝晒图泄露真实宽带地址。

---

## 合规开源数据源清单

| 用途 | 数据来源 | 许可 / 条款 |
|---|---|---|
| 主离线地理（国家/城市） | [DB-IP Lite](https://db-ip.com/)（经 `sapics/ip-location-db`） | **CC BY 4.0**（全站页脚挂 DB-IP 回链） |
| ASN 路由 & 第二离线地理 | [`sapics/ip-location-db`](https://github.com/sapics/ip-location-db)（`origin-asn`、`user-country`） | **PDDL v1.0** |
| ASN 机构分类 | [`ipverse/as-metadata`](https://github.com/ipverse/as-metadata)（`as.json`） | **CC0-1.0** |
| 登记国（原生/广播判定） | 五大 RIR Delegated 统计文件（ARIN / RIPE / APNIC / LACNIC / AFRINIC） | 公开注册统计（离线查询，不刷 RDAP） |
| 黑名单 & `/24` 邻居污染 | [`stamparm/ipsum`](https://github.com/stamparm/ipsum) | **Unlicense** |
| 实时恶意流量封禁名单 | [`bitwire-it/ipblocklist`](https://github.com/bitwire-it/ipblocklist)（`outbound` + `inbound`） | **MIT** |
| 极恶意网段与 ASN 黑名单 | [Spamhaus DROP & ASN-DROP](https://www.spamhaus.org/drop/) | Free Fair Use |
| 高频代理 Bot 网段 | [`antoinevastel/avastel-bot-ips-lists`](https://github.com/antoinevastel/avastel-bot-ips-lists) | **MIT** |
| Tor 出口节点清单 | [`SecOps-Institute/Tor-IP-Addresses`](https://github.com/SecOps-Institute/Tor-IP-Addresses) | **MIT** |
| 10 家主流商业 VPN 出口 | [`Joe12387/open-source-vpn-ip-lists`](https://github.com/Joe12387/open-source-vpn-ip-lists) | **CC0-1.0** |
| 云厂商 / 机房网段 | [`harrisonwang/detect-radar`](https://github.com/harrisonwang/detect-radar) & [`rezmoss/cloud-provider-ip-addresses`](https://github.com/rezmoss/cloud-provider-ip-addresses) | **MIT / CC0-1.0** |
| Apple 私密转发豁免 | Apple Private Relay Egress CSV | Apple 官方公开名单 |
| 在线地理与实时黑名单补充 | [`ipwho.is`](https://ipwho.is/) / `GeoJS` + Cloudflare DoH 5 源 DNSBL | 允许免费商用 / 公开 DNSBL |

---

## 本地开发

环境要求：**Node.js 22+**、**pnpm 10/11+**。

```bash
# 1. 安装依赖
pnpm install

# 2. 构建 15 路离线紧凑二进制索引到 ./data/（约 40–70 秒，零外部 API Key）
pnpm datasets:build

# 3. 启动本地开发服务器
pnpm dev
```

常用校验命令：

```bash
pnpm typecheck                  # TypeScript 严格类型检查
pnpm test                       # 运行全量 Vitest 单测（含 53 IP 基准校准红线）
pnpm build                      # Next.js 生产构建
pnpm check                      # typecheck + test + build 全量校验

# 启动服务后运行 53 IP 基准评测脚本
node scripts/benchmark-compare.mjs --base-url=http://127.0.0.1:3000
```

可选环境变量见 [`.env.example`](.env.example)：未配置 `DATABASE_URL` 时自动优雅降级为内存 LRU + 本地 JSON 文件缓存（默认 `.cache/ipqc-store.json`，可通过 `IPQC_CACHE_DIR` 自定义），零外部依赖即可完整启动。

---

## 低内存 VPS（1GB RAM）原生部署

面向 1GB 内存 Linux（EL9 / x86_64）机器，采用 **GitHub Actions 云端构建 + 原生 Node 22 + systemd + Nginx 80 反代** 架构，跳过 Docker 与本机编译开销，稳控常驻内存 `< 360MB`：

1. **GitHub Actions 双流水线**（`.github/workflows/`）：
   - [`release-app.yml`](.github/workflows/release-app.yml)：`main` 分支推送自动执行 `typecheck` + `test` + `standalone` 构建，发布 `ipqc-app-linux-x64.tar.gz` 与 SHA-256 至 Release `app-latest` 及 `app-<short-sha>`。
   - [`update-datasets.yml`](.github/workflows/update-datasets.yml)：每日 UTC 02:00（北京时间 10:00）在 7GB 内存 Runner 上构建全部离线索引并发布至 Release `datasets-latest`。
2. **VPS 端一键初始化与原子更新**（`deploy/`）：
   - [`deploy/bootstrap-vps.sh`](deploy/bootstrap-vps.sh)：在 EL9 机器上安装 Node 22 LTS、创建低权限 `ipqc` 用户、初始化 `/opt/ipqc/{releases,data,cache}` 与随机密钥 `.env`、安装 `systemd` 服务与 Nginx 80 端口反代配置（绝不触碰 443 端口），并配置每日定时拉取数据集。
   - [`deploy/update-data.sh`](deploy/update-data.sh)：下载并校验 `datasets-latest`，原子替换 `/opt/ipqc/data` 并触发运行中 Node 进程热重载（零重启）。
   - [`deploy/update-app.sh`](deploy/update-app.sh)：下载并校验 `app-latest`，原子切换 `/opt/ipqc/current` 软链、重启服务并探测 `/api/version`，失败自动回滚至上一版本。

```bash
# 首次初始化（EL9 x86_64）
sudo bash deploy/bootstrap-vps.sh

# 首次拉取离线索引与应用上线
sudo /opt/ipqc/bin/update-data.sh
sudo /opt/ipqc/bin/update-app.sh
```

---

## 参考与致谢

- 本项目中 Claude 相关的封号风险体检维度与稳定性排查框架参考了 [claudeasy.com](https://claudeasy.com/) 的实践整理，特此致谢。

---

## 数据署名与开源许可

- 地理定位包含 DB-IP Lite 数据：[IP Geolocation by DB-IP](https://db-ip.com/)（CC BY 4.0）。
- 发现 IP 分类、归属地或评分误判，欢迎在站点 `/corrections` 页面直接提交纠错或提 Issue。
- 本仓库自有代码以 **MIT License** 开源（具体第三方离线数据集遵循各自原始许可证）。
