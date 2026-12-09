import type { Metadata } from 'next';
import Link from 'next/link';
import { ClaudeWorkbench } from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput } from '@/components/ui/theme-tokens';

interface ClaudePageProps {
  searchParams: Promise<{ ip?: string | string[] }>;
}

export async function generateMetadata({
  searchParams,
}: ClaudePageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const extracted = rawIp ? extractIpFromUserInput(rawIp)?.ip : null;

  if (extracted || (rawIp && rawIp.trim())) {
    return {
      title: `Claude IP 专检 · ${extracted || rawIp!.trim()}`,
      description: `查看 ${extracted || rawIp!.trim()} 在 Claude 网络层面的地区与纯净度诊断结果。`,
      robots: { index: false, follow: true },
      alternates: { canonical: '/claude' },
    };
  }

  return {
    title: 'Claude IP 检测与环境一致性排查',
    description:
      '专为 Claude 与 Claude Code 用户打造的 IP 与网络环境检测页：实测 api.anthropic.com 接口信号、claude.ai 出口地区、中文痕迹加权与网页/终端出口联动对比。',
    alternates: { canonical: '/claude' },
  };
}

const CLAUDE_FAQS: FaqEntry[] = [
  {
    q: '为什么浏览器请求 api.anthropic.com 返回 401 反而代表「地区可访问信号」？',
    a: '因为我们在检测时不传递任何 API Key。如果当前出口 IP 处于 Anthropic 支持地区且未被边缘防火墙拦截，请求会顺利通过区域检查并到达认证层，服务器便会返回标准的 HTTP 401（缺少鉴权凭证）；反之若返回 403，则说明在网络层已触发地区限制或边缘风控拦截。',
  },
  {
    q: '如果 api.anthropic.com 请求报网络错误，为什么判「测不到」而不是「地区不支持」？',
    a: '当边缘 WAF 直接拦截请求时，响应头往往不包含跨域允许头（Access-Control-Allow-Origin），浏览器处于安全策略无法区分这是“网络超时”“DNS 异常”还是“无跨域头的 403”。按照 IPQC 严谨原则，无法确证时直说「测不到」，并建议结合 claude.ai/cdn-cgi/trace 地区与本机 curl 状态码一起核对。',
  },
  {
    q: 'Claude 网页端显示正常，为什么 Claude Code 命令行仍然被拒？',
    a: '这是桌面端开发者最高频的隐蔽问题：浏览器和终端进程往往读取不同的网络路由设置，导致网页走了支持的海外出口，终端却落回了不受支持的地区或高风险公共段。使用本页内嵌的「网页 vs 终端出口联动」即可在 10 秒内验证两边是否一致。',
  },
  {
    q: '为什么本页不再给中文浏览器系统打一个低分？',
    a: '很多海外华人或双语开发者本机就是中文系统，强行给中文字体或系统语言挂低分容易制造无谓焦虑。本页将重点放在真正影响访问的网络出口、接口可达性、WebRTC 额外地址以及网页与终端出口一致性上，系统时区与语言仅在明细中冷静展示。',
  },
  {
    q: '显示「地区可访问」就能保证新注册或订阅 Claude Pro/Max 不被封号吗？',
    a: '绝不能划等号。所有平台标签只代表当前网络和 IP 层面，账号注册邮箱信誉、手机号验证、绑卡发卡行地区、账单地址一致性以及实际对话与 API 调用行为，都会独立影响平台风控结论。',
  },
];

export default async function ClaudePage({ searchParams }: ClaudePageProps) {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const lookupIp = rawIp ? (extractIpFromUserInput(rawIp)?.ip ?? null) : null;

  return (
    <PageShell>
      <ClaudeWorkbench initialLookupIp={lookupIp} />

      {/* Differentiated SSR Diagnostic Guide for Claude */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        aria-label="Claude IP 与网络环境排查说明"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          Claude 网络环境排查指南：IP、中文痕迹与终端出口
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么不能只看 Claude 地区静态名单？
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              多数传统 IP 检测站只把你的 IP 归属国拿去和一份静态表格比对，就草率给出“支持”结论。但实际访问 Claude 时，至少存在三层容易被忽略的网络差异：其一，你在通用测速站看到的出口 IP，和访问{' '}
              <code className="font-mono-qc">claude.ai</code> 时的实际出口可能因为分流策略完全不同；其二，即使定位在支持国家，如果所属网段属于高频共享机房、商业 VPN 或同 /24 污染严重的 VPS，依然容易触发身份验证或风控提示。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              IPQC 在本页同时执行三步核验：读取 <code className="font-mono-qc">claude.ai/cdn-cgi/trace</code> 确认 Claude 边缘实际看到的出口 IP 与国家，直接向{' '}
              <code className="font-mono-qc">api.anthropic.com/v1/models</code> 发起只读跨域探针核对接口状态码，再叠加本机离线黑名单、机房特征与同段污染度，给出清晰的网络层结论。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              环境一致性排查：从 WebRTC 到终端一致性
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              当你排查突然出现的身份验证弹窗或账号异常时，建议按以下顺序逐项核对网络与本地环境一致性（仅作诊断自查）：
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>出口 IP 类型与稳定性</strong>：优先避免高污染公共 VPS、Tor 出口及频繁跨国切换出口地区；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>时区与语言自洽</strong>：核对系统时区是否与出口 IP 所在时区差 8～16 小时，浏览器首选语言与区域格式是否冲突；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>WebRTC 与 IPv6 侧漏</strong>：检查是否同时存在公网 IPv6 双栈或 WebRTC 暴露额外国内公网地址；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>网页与终端统一</strong>：使用 Claude Code 等命令行工具前，通过{' '}
                <Link href="/cli" className="font-semibold underline underline-offset-3">
                  终端出口联动对比
                </Link>{' '}
                确认 CLI 出口与网页出口一致。
              </li>
            </ul>
          </article>
        </div>

        <div className="mt-6">
          <h3 className="font-serif-qc m-0 mb-3 text-[16px] font-bold">
            Claude IP 检测常见问题
          </h3>
          <FaqAccordion items={CLAUDE_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
