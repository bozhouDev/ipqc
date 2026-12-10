/**
 * Anthropic API 终端直连诊断命令（前后端共享单一真源）：
 * - 第一条查询当前终端经由 Cloudflare 访问 api.anthropic.com 的真实出口 IP 与边缘节点；
 * - 第二条以独立 6 秒超时请求 /v1/models 核对本次鉴权层可达性与 HTTP 状态码（绝不使用 curl | bash）。
 */
export const ANTHROPIC_DIRECT_CHECK_CMD =
  'curl -sS --max-time 6 https://api.anthropic.com/cdn-cgi/trace | grep -E "^(ip|loc|colo)="; curl -sS --max-time 6 -o /dev/null -w "Anthropic API HTTP %{http_code} (401=到达鉴权层, 403=请求被拒)\\n" https://api.anthropic.com/v1/models';
