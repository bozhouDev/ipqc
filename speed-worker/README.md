# IPQC 自建零流量费测速边缘节点（Cloudflare Worker）

这是独立于 IPQC 主站与数据库的无状态边缘测速节点，部署在 Cloudflare Workers 上（无出站流量费、零第三方运行时依赖），用于支撑 `/network-boost` 的真实下载测速、上传测速与并发高负载延迟采样。

未部署本 Worker 时，主站默认自动回退至 Cloudflare 公共边缘测速端点；部署并配置 `NEXT_PUBLIC_SPEED_ENDPOINT` 后，浏览器会自动无缝切换至自有 `speed.ipqc.cc` 节点。

## 接口说明

| 接口 | 说明 | 硬上限与安全防护 |
| --- | --- | --- |
| `GET /ping` | 返回 `200 ok`（2 字节），用于同节点空闲延迟基线与并发高负载 ping | `Cache-Control: no-store`、`Timing-Allow-Origin: *`、`X-Edge-Colo` |
| `GET /down?bytes=N` | `ReadableStream` 分块输出不可压缩随机字节（预生成 64KB 随机缓冲 + 逐块轻量扰动，防压缩作弊） | 严格校验 `0 <= N <= 8388608`（8 MB），非法或超限返回 `400` |
| `POST /up` | 流式读取并直接丢弃请求体，返回 `{ ok: true, receivedBytes, colo }` | 同时校验 `Content-Length` 与流式已读字节，上限 `4194304`（4 MB），超限立刻返回 `413` 断开 |
| `OPTIONS *` | CORS 预检 | 仅放行 `ALLOWED_ORIGINS` 白名单；非白名单 `Origin` 一律返回 `403` 防盗刷 |

## 一键部署与主站接入

前提：`ipqc.cc` 已托管在当前 Cloudflare 账号 DNS 下，且本机已安装 Node.js 20+。

1. 进入目录并登录 Cloudflare（首次部署需要）：

```bash
cd speed-worker
npx wrangler login
```

2. 一条命令发布并自动绑定自定义域名 `speed.ipqc.cc`：

```bash
npx wrangler deploy
```

> 若首次只想先发到 `*.workers.dev` 调试，可暂时注释 `wrangler.toml` 中的 `routes` 段后再执行 `npx wrangler deploy`。

3. 验收节点（确认白名单放行、非白名单拦截、上限校验与边缘机房头）：

```bash
curl -i -H "Origin: https://ipqc.cc" https://speed.ipqc.cc/ping
curl -i -H "Origin: https://evil.example" https://speed.ipqc.cc/ping
curl -i -H "Origin: https://ipqc.cc" "https://speed.ipqc.cc/down?bytes=1024" -o /dev/null
```

预期：`https://ipqc.cc` 返回 `200` 且包含 `X-Edge-Colo`、`Timing-Allow-Origin: *`；`https://evil.example` 返回 `403`。

4. 在 IPQC 主站环境变量（`.env` 或部署平台环境变量）中配置并重新构建发布：

```env
NEXT_PUBLIC_SPEED_ENDPOINT=https://speed.ipqc.cc
```

> 如需增加预览域名白名单，修改 `speed-worker/wrangler.toml` 中的 `ALLOWED_ORIGINS`（逗号分隔）并重新执行 `npx wrangler deploy` 即可。

## 隐私与停用回退

- 本 Worker 为纯内存流式处理，不落库、不写日志、不回显也不保存用户公网 IP。
- 如需临时停用自有节点，清空主站 `NEXT_PUBLIC_SPEED_ENDPOINT` 并重新部署即可自动回退至 Cloudflare 公共边缘测速端点。
