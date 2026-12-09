# IPQC VPS 部署与 Nginx 配置同步说明

## 1. 自动发布链路边界（不会自动同步 Nginx）

- GitHub Actions（`.github/workflows/release-app.yml`）仅打包 `.next/standalone`、`.next/static` 与 `public/`，并通过受限 SSH Key 触发 VPS 上的 `deploy/deploy-from-ci.sh`。
- `deploy/deploy-from-ci.sh` 仅白名单放行 `app-latest` / `app-<sha>` 并调用 `/opt/ipqc/bin/update-app.sh`。
- `deploy/update-app.sh` 仅原子切换 `/opt/ipqc/current` 并执行 `systemctl restart ipqc`，**不会自动覆盖或重载 `/etc/nginx/conf.d/ipqc.conf`**。
- Nginx 配置仅在首次执行 `deploy/bootstrap-vps.sh` 时写入，后续修改 `deploy/nginx-ipqc.conf` 后须手动同步并重载 Nginx。

## 2. `/api/card` 专属 Nginx 配置说明（必在 `location ^~ /api/` 之前）

`deploy/nginx-ipqc.conf` 已为无状态动态访客 SVG 接口增加精确匹配块 `location = /api/card`（放在 `location ^~ /api/` 之前，Nginx 精确匹配优先级高于前缀匹配）：

```nginx
location = /api/card {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_cache off;
    access_log off;
    proxy_connect_timeout 5s;
    proxy_read_timeout 10s;
    proxy_send_timeout 10s;

    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $ipqc_forwarded_proto;
    proxy_set_header CF-Connecting-IP $http_cf_connecting_ip;
    proxy_set_header CF-IPCountry $http_cf_ipcountry;
    proxy_set_header CF-Ray $http_cf_ray;
}
```

关键作用：
1. **防共享缓存串号**：`proxy_cache off;` + 透传应用层 `CDN-Cache-Control: no-store`、`Cloudflare-CDN-Cache-Control: no-store`。
2. **启用浏览器 60 秒私有短缓**：不追加 `location ^~ /api/` 的 `add_header Cache-Control "no-store..."`，完整透传应用层 `Cache-Control: private, max-age=60, must-revalidate`（405 响应则透传应用层 `Cache-Control: no-store`）。
3. **零磁盘访问日志**：`access_log off;` 避免在 Nginx 磁盘日志中留存外站访客拉卡的 IP 与 Referer 记录。

> **若尚未同步 `location = /api/card` 到 VPS Nginx**：请求会落入旧的 `location ^~ /api/`，Nginx 会用 `add_header` **额外追加**第二条 `Cache-Control: no-store, no-cache, must-revalidate, private` 与应用层 `private, max-age=60, must-revalidate` 并存。这**不会导致访客串号**（共享缓存仍被禁），但会让浏览器退化为每次请求回源、且 Nginx 仍会写磁盘访问日志。

## 3. 安全同步与重载步骤（仅监听 80 端口，严禁添加 443）

```bash
# 1. 本地校验配置中绝不含 443 监听
grep -qE 'listen[^;]*443' deploy/nginx-ipqc.conf && echo "ABORT: found 443" && exit 1

# 2. 将 deploy/nginx-ipqc.conf 同步至 VPS /etc/nginx/conf.d/ipqc.conf 后，在 VPS 上执行：
sudo nginx -t && sudo systemctl reload nginx

# 3. 线上响应头验收（200 与 405）
curl -sI https://ipqc.cc/api/card
curl -sI -X POST https://ipqc.cc/api/card
```

## 4. 每日指标巡检：`/api/card` 零隐私纯聚合计数

运行中进程在内存维护纯数字聚合计数（不记录任何 IP、Referer 或明细），可通过现有只读状态接口查看：

```bash
curl -s https://ipqc.cc/api/version | jq .cardMetrics
# 字段：startedAt / requests / rateLimited / rateLimitedBy.{ip,referer,global}
```
