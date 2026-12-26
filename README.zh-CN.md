# IPQC · 公开透明的 IP 纯净度与 AI 网络环境检测站

[English](README.md) | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/bozhouDev/ipqc/actions/workflows/ci.yml/badge.svg)](https://github.com/bozhouDev/ipqc/actions/workflows/ci.yml)
[![Update Offline Datasets](https://github.com/bozhouDev/ipqc/actions/workflows/update-datasets.yml/badge.svg)](https://github.com/bozhouDev/ipqc/actions/workflows/update-datasets.yml)

**IPQC** 是一个开源、免人机验证、免登录的 IP 纯净度与 AI 网络环境检测工具，将多源网络信号转化为客观、可复核的检测结论。

**在线体验：** [ipqc.cc（中文站）](https://ipqc.cc) · [ipqc.cc/en（英文站）](https://ipqc.cc/en) · [公开评分方法论](https://ipqc.cc/methodology)

---

## 核心能力

- **客观中立、带硬上限的公开评分引擎**：
  - 核心引擎与 [`https://ipqc.cc/methodology`](https://ipqc.cc/methodology) 共享同一份单一真源规则表（[`src/lib/scoring/rules-metadata.ts`](src/lib/scoring/rules-metadata.ts)），每一项扣分与数据源均可溯源核对。
  - 严格防止「欢乐表」：Tor 出口封顶 `≤ 30`、极高危黑名单（`IPsum ≥ 8` / Spamhaus DROP）封顶 `≤ 25`、确认开放/代理 Bot 封顶 `≤ 50`、确认商业 VPN 与 Cloudflare WARP 封顶 `≤ 58`、高频公共 VPS 机房段封顶 `≤ 78`。
  - 对 Apple iCloud Private Relay（固定 `86` 分）、全球 Anycast 公共基础设施、以及清白接入网段命中单家邮件策略 DNSBL（含移动 CGNAT 命中 DroneBL）执行合理豁免；证据不足时绝不强行给 100 分。
- **15+ 合规免费数据源 + 紧凑二进制内存索引**：
  - 通过 [`scripts/build-datasets.mjs`](scripts/build-datasets.mjs) 流式构建为排序 `Uint32Array` / `BigUint64Array` 紧凑二进制索引（磁盘索引约 100 MB，查询延迟 `< 0.1 ms`），支持基于 `manifest.json` 变更的零停机原子热重载。
  - 结合构建期自研 **ASN 污染密度指数**、**Cloudflare DoH 实时 DNSBL** 与 **双库离线地理 + `ipwho.is` 交叉校验**，严格规避 `ip-api.com` 免费非商用版或 `ipapi.is` 等违约数据源。
- **三阶段零假象流式浏览器探针**：
  - 首屏极速输出公网 IP 与离线评分，绝不闪现 `127.0.0.1` 或提前报喜。
  - AI 平台检测（`/claude`、`/chatgpt`、`/gemini`）严格使用 `地区可访问 / IP 有风险 / 地区不支持 / 测不到` 四档克制状态标签，绝不承诺不封号，也不提供任何绕过教程。
  - 完整覆盖纯域名双栈出口、多站分流对照（含国内出口与国内直连 IPv6）、国内外 STUN WebRTC 对比、浏览器端 DNS 泄露检测与本地历史对比。
- **网页 vs 终端 `curl` 出口联动（`/cli`）**：
  - 生成 2 分钟有效只读口令（`curl -s "https://ipqc.cc/cli?t=xxxx"`），实时比对浏览器与终端的出口一致性，并附带本机只读直测 `api.anthropic.com` 命令（绝无 `curl | bash`）。
  - 支持 `curl -s "https://ipqc.cc/?ip=45.76.1.1"` 终端纯文本质检与 `curl -s "https://ipqc.cc/?format=md"` 一键输出 NodeSeek 风格 Markdown 评测卡。
- **默认隐私脱敏导出**：
  - 支持持久化隐私脱敏开关；导出高清质检图与 Markdown 报告时默认脱敏主 IP 与第二公网 IP（WebRTC），防止分享截图泄露真实宽带地址。
- **网络体检与提速（`/network-boost`）**：
  - 只读 5 维浏览器流畅度体检与独立非计分安全/隐私检查，附带分系统可还原优化步骤、脱敏 AI 排查提示词，并支持自建零流量费 Cloudflare Worker 测速节点（[`speed-worker/`](speed-worker/README.md)）。

---

## 本地快速开始

环境要求：**Node.js 22.13+**、**pnpm 10/11+**，构建 IPLocate 数据需要 `unzip`。

```bash
# 1. 安装依赖
pnpm install

# 2. 构建离线紧凑二进制索引至 ./data/（约 40–70 秒，无需任何外部 API Key）
pnpm datasets:build

# 3. 启动本地开发服务器
pnpm dev
```

常用校验命令：

```bash
pnpm typecheck   # TypeScript 严格类型检查
pnpm test        # 运行全量 Vitest 单元测试
pnpm build       # Next.js 生产构建
pnpm check       # 依次执行 typecheck + test + build
```

---

## 配置说明：零配置默认 vs 可选配置

IPQC 支持**零环境变量、零外部数据库**开箱启动；所有可选环境变量见 [`.env.example`](.env.example)。

| 配置项 / 模块 | 零配置默认行为 | 可选配置说明 |
|---|---|---|
| 存储与缓存（`DATABASE_URL`、`IPQC_CACHE_DIR`） | 自动降级为内存 LRU + 本地 JSON 文件缓存（`.cache/ipqc-store.json`） | 配置 PostgreSQL 连接串（`DATABASE_URL`）或自定义本地缓存目录（`IPQC_CACHE_DIR`） |
| 离线索引目录（`IPQC_DATA_DIR`） | 默认读取项目根目录 `./data/` | 指定自定义数据目录（如 VPS 上的 `/opt/ipqc/data`） |
| 站点地址与校验密钥（`NEXT_PUBLIC_BASE_URL`、`IPQC_SESSION_SECRET`） | 默认 `https://ipqc.cc` 及进程启动期随机密钥 | 配置自定义域名与固定随机签名密钥（用于 CLI 会话与纠错令牌校验） |
| 测速边缘节点（`NEXT_PUBLIC_SPEED_ENDPOINT`） | `/network-boost` 默认回退至 Cloudflare 公共边缘测速端点 | 部署自有 [`speed-worker/`](speed-worker/README.md) 到 Cloudflare Workers |
| 权威 DNS 观测节点（`DNS_OBSERVER_URL`、`DNS_OBSERVER_KEY`） | 不启用；`/dns-leak-test` 保留第三方 DNS 回显探测 | 自建部署 [`dns-observer/`](dns-observer/README.md)（Go 权威 DNS 服务） |
| 独立检测引擎（`IPQC_ENGINE_URL`、`IPQC_ENGINE_SECRET`） | 使用主站内置离线索引 + Cloudflare DoH + `ipwho.is` / GeoJS | 部署独立 [`engine/`](engine/package.json)（Unbound DNSBL 与扩展核验） |
| 访问统计（`UMAMI_URL`、`UMAMI_WEBSITE_ID`） | 完全关闭，不发送任何统计请求 | 对接第一方自建 Umami 统计转发 |
| 合规开关（`IPAPI_IS_KEY`、`IPAPI_IS_ALLOW_PRIVATE_ONLY`） | 默认彻底禁用（`false`） | 为遵守上游服务条款，公开部署严禁开启 |

---

## 隐私边界与外部网络请求说明

IPQC 不构建用户查询追踪数据库，并在默认导出中对 IP 进行脱敏处理。执行检测时，外部网络请求严格划分如下两层边界：

| 运行位置 | 请求目标 / 机制 | 用途与隐私边界 |
|---|---|---|
| **服务端** | Cloudflare DoH（`cloudflare-dns.com/dns-query`） | 为当前待检 IPv4/IPv6 查询 9 家商用合规公开 DNSBL 与 PTR 反向域名。 |
| **服务端** | `ipwho.is`（兜底：`get.geojs.io`） | 启用在线补充时交叉核验城市、经纬度与时区（按 `/24` 或 `/48` 前缀缓存）。 |
| **服务端** | `status.claude.com/api/v2/summary.json` | 仅 `/claude` 专页由服务端拉取并进程内存缓存（单实例每 60 秒最多一次），绝不转发访客 IP、Cookie 或 UA。 |
| **服务端** | 可选独立 `engine/` 或 `dns-observer/` | 仅在显式配置 `IPQC_ENGINE_URL` 或 `DNS_OBSERVER_URL` 时调用。 |
| **浏览器端** | 双栈出口与网站分流探测 | 由用户浏览器本地直接请求（如 `icanhazip.com`、`ipify.org`、`cloudflare.com/cdn-cgi/trace`、`cloudflare-cn.com`、`claude.ai`、`chatgpt.com`、`github.com` 及国内多源端点），用于测量真实分流出口。 |
| **浏览器端** | WebRTC STUN 与 `/network-boost` | 并发探测 Google、Cloudflare、Bilibili、小米、芒果 TV STUN；`/network-boost` 仅在用户主动点击「开始体检」后才发起测速与延迟采样。 |

> [!IMPORTANT]
> **许可与基础设施边界声明：** 本仓库的 **MIT License 仅授予源代码使用权利**，**不包含**商标/品牌背书授权，也**不授予**对官方站点 `ipqc.cc`、权威 DNS 观测节点（`d.ipqc.cc`）、边缘测速节点（`speed.ipqc.cc`）或托管 API 基础设施的无限制免费访问权。私有自部署请使用自有域名、自建离线数据集及可选配套组件。

---

## 合规开源数据源与署名清单

| 用途 | 数据来源 | 许可 / 条款 |
|---|---|---|
| 仅供核对的离线定位，不进入主定位或评分 | [MaxMind GeoLite2](https://www.maxmind.com/)（经 sapics，IPv4 城市及 IPv6 国家） | [GeoLite EULA](https://www.maxmind.com/en/geolite/eula) 与 CC BY-SA 4.0 |
| 国家对照与 ASN 机构域名 | [IPLocate.io](https://www.iplocate.io/) 提供[免费库](https://github.com/iplocate/ip-address-databases)，按最长前缀整理，仅在 ASN 一致时补空域名。独立对照不参与投票或评分 | 处理后的独立库沿用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 主离线地理（国家 / 城市） | [DB-IP Lite](https://db-ip.com/)（经 `sapics/ip-location-db`） | **CC BY 4.0**（页脚署名：`IP Geolocation by DB-IP`） |
| BGP 邻接与 ASN 前缀观测 | [RouteViews](https://www.routeviews.org/) & [RIPE RIS](https://ris.ripe.net/) | **CC BY 4.0**（RouteViews）/ RIPE NCC RIS 条款 |
| ASN 路由 & 第二离线地理 | [`sapics/ip-location-db`](https://github.com/sapics/ip-location-db)（`origin-asn`、`user-country`） | **PDDL v1.0** |
| ASN 机构分类 | [`ipverse/as-metadata`](https://github.com/ipverse/as-metadata)（`as.json`） | **CC0-1.0** |
| 登记国（原生 / 广播判定） | 五大 RIR Delegated 统计文件（ARIN / RIPE / APNIC / LACNIC / AFRINIC） | 公开注册统计（离线查询，不刷实时 RDAP） |
| 多源聚合黑名单 & `/24` 邻居 | [`stamparm/ipsum`](https://github.com/stamparm/ipsum) | **Unlicense** |
| 实时恶意出站与入站扫描名单 | [`bitwire-it/ipblocklist`](https://github.com/bitwire-it/ipblocklist)（`outbound` + `inbound`） | **MIT** |
| 极恶意网段与 ASN 黑名单 | [Spamhaus DROP / DROPv6 & ASN-DROP](https://www.spamhaus.org/drop/) | **Spamhaus Free Fair Use** |
| 高频代理 Bot 网段 | [`antoinevastel/avastel-bot-ips-lists`](https://github.com/antoinevastel/avastel-bot-ips-lists) | **MIT** |
| Tor 出口节点清单 | [`SecOps-Institute/Tor-IP-Addresses`](https://github.com/SecOps-Institute/Tor-IP-Addresses) | **MIT** |
| 商业 VPN 公开出口清单 | [`Joe12387/open-source-vpn-ip-lists`](https://github.com/Joe12387/open-source-vpn-ip-lists) | **CC0-1.0** |
| 云厂商 / 机房网段 | [`harrisonwang/detect-radar`](https://github.com/harrisonwang/detect-radar) & [`rezmoss/cloud-provider-ip-addresses`](https://github.com/rezmoss/cloud-provider-ip-addresses) | **MIT / CC0-1.0** |
| Apple 私密转发豁免 | Apple Private Relay Egress CSV | Apple 官方公开名单 |
| 在线地理与实时黑名单补充 | [`ipwho.is`](https://ipwho.is/) / `GeoJS` + Cloudflare DoH（9 家合规 DNSBL） | 允许免费商用 / 公开 DNSBL |

---

## 部署概览

面向 **1 GB 内存 Linux（EL9 / `x86_64`）VPS**，仓库内置了 **GitHub Actions 云端构建 + 原生 Node.js 22 + systemd + Nginx 80 反代** 方案，可将常驻内存稳控在 **360 MB 以内**：

1. **GitHub Actions 双流水线**（[`.github/workflows/`](.github/workflows/)）：
   - [`release-app.yml`](.github/workflows/release-app.yml)：推送 `main` 时自动执行 `typecheck`、`test` 与 `standalone` 构建，发布 `ipqc-app-linux-x64.tar.gz` 及 SHA-256 校验文件。
   - [`update-datasets.yml`](.github/workflows/update-datasets.yml)：每日 UTC 02:00 在 GitHub Runner 上构建 RouteViews BGP 邻接与全量离线索引，并发布至 `datasets-latest`。
2. **VPS 初始化与原子更新**（[`deploy/README.md`](deploy/README.md)）：
   - [`deploy/bootstrap-vps.sh`](deploy/bootstrap-vps.sh)：在 EL9 机器上安装 Node 22 LTS、低权限 `ipqc` 用户、`/opt/ipqc/{releases,data,cache}`、`systemd` 服务与 Nginx 80 端口反代。
   - [`deploy/update-data.sh`](deploy/update-data.sh)：下载校验 `datasets-latest`，原子替换 `/opt/ipqc/data` 并触发运行中进程零重启热重载。
   - [`deploy/update-app.sh`](deploy/update-app.sh)：下载校验 `app-latest`，原子切换 `/opt/ipqc/current` 并探测 `/api/version`，失败自动回滚。

> **Docker 说明：** 仓库内已包含基础 [`Dockerfile`](Dockerfile) 用于构建 Next.js standalone 镜像；开箱即用的多架构自托管 Docker Compose 编排与自动数据集拉取方案将在下一阶段补全。

---

## 参与贡献、安全与支持

- **贡献指南：** 请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 了解目录结构、合规红线与适合新手的任务。
- **安全漏洞上报：** 请阅读 [SECURITY.md](SECURITY.md)，通过 GitHub Private Security Advisory 或 `contact@ipqc.cc` 私密反馈，请勿在公开 Issue 中披露安全漏洞。
- **使用支持与 IP 纠错：** 参见 [SUPPORT.md](SUPPORT.md)，或前往 [ipqc.cc/corrections](https://ipqc.cc/corrections) 在线提交归属地/类型纠错。
- **行为准则：** 参见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 致谢

- 本项目中 Claude 相关的风控排查维度与稳定性检查思路参考了 [claudeasy.com](https://claudeasy.com/) 的实践整理，特此致谢。

## 开源许可

- 本仓库自有源代码以 [MIT License](LICENSE) 开源（`Copyright (c) 2026 bozhouDev`）。
- 第三方离线数据集继续遵循各自上游原始许可证，包含 [DB-IP Lite](https://db-ip.com/)（**CC BY 4.0**）。
