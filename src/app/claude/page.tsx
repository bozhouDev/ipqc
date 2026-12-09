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
      title: `Claude 综合环境与 IP 专检 · ${extracted || rawIp!.trim()}`,
      description: `查看 ${extracted || rawIp!.trim()} 在 Claude 网络层面的地区合规性、出口信誉与综合环境风控诊断结果。`,
      robots: { index: false, follow: true },
      alternates: { canonical: '/claude' },
    };
  }

  return {
    title: 'Claude 综合环境检测与风控风险排查',
    description:
      '专为 Claude 与 Claude Code 用户打造的综合环境与风控检测页：实测 4 域名出口与耗时、9 维整体环境核查（地区、IP 信誉、DNS、WebRTC、IPv6、时区语言、浏览器自洽与 7 日稳定性）、5 档风控评估与网页/终端出口联动对比。',
    alternates: { canonical: '/claude' },
  };
}

const CLAUDE_FAQS: FaqEntry[] = [
  {
    q: 'Claude 综合环境分（0–100）与 5 档风控等级是怎么算出来的？',
    a: '综合环境分从 100 分起算，结合 Anthropic 平台特点，综合评估地区合规、出口 IP 类型与黑名单、同 /24 邻居与 ASN 污染、多域名与终端出口一致性、DNS/WebRTC/IPv6 传输泄露、浏览器环境自洽度及 7 日出口稳定性共 9 个维度，并在命中受限地区、Tor 或高危黑名单时施加硬上限封顶，最终映射为「环境自然 · 极低风控风险」至「极高封号/风控风险」共 5 档。所有权重均公开在评分方法页。',
  },
  {
    q: '为什么浏览器请求 api.anthropic.com 返回 401 反而代表「地区可访问信号」？',
    a: '因为我们在检测时不传递任何 API Key。如果当前出口 IP 处于 Anthropic 支持地区且未被边缘防火墙拦截，请求会顺利通过区域检查并到达认证层，服务器便会返回标准的 HTTP 401（缺少鉴权凭证）；反之若返回 403，则说明在网络层已触发地区限制或边缘风控拦截。',
  },
  {
    q: 'Claude 网页端显示正常，为什么 Claude Code 命令行仍然被拒？',
    a: '这是桌面端开发者最高频的隐蔽问题：浏览器和终端进程往往读取不同的系统网络路径，导致网页走了支持的海外出口，终端却落回了不受支持的地区或高风险公共段。使用本页内嵌的「网页 vs 终端出口联动」即可在 10 秒内验证两边是否一致，且结果会实时参与上方综合环境分计算。',
  },
  {
    q: '中文系统用户配合干净海外住宅宽带，会被误判成高风控风险吗？',
    a: '不会。很多海外华人与双语开发者日常就使用中文系统与浏览器。本页对正常中文界面、国内 STUN 分流保持温和克制——国内 STUN 分流仅作提示（0 扣分），时区与语言对齐差异严格限制总扣分上限且绝不触发红牌，不会把正常中文用户误判为高危。真正重权重的是受限地区、黑名单、商业 VPN、国外 STUN 泄露、DNS 泄露以及设备内部时钟或自动化特征矛盾。',
  },
  {
    q: '网页检测和桌面端排查有什么边界？满分是否代表绝对不会封号？',
    a: '绝不能划等号。浏览器端可以客观观测出口 IP、多域名路由、DNS/WebRTC/IPv6、时区语言、定位权限与浏览器指纹自洽性；但本机 .claude/ 本地配置与残留文件、系统级定位开关、账号注册邮箱信誉、手机号验证、绑卡发卡行地区与实际对话行为均属于网页不可见的范畴。本页评估仅代表当前网络与浏览器环境层面的风控风险，不构成不封号保证。',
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
        aria-label="Claude 综合环境与风控排查说明"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          Claude 综合环境排查指南：9 维核查、5 档风控与网页检测边界
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么只查单一 IP 归属国远远不够？
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              多数传统检测页仅把一个 IP 拿去比对静态国家表，就草率给出“支持”结论。但在实际使用 Claude 与 Claude Code 时，风控信号往往来自多个维度的叠加：访问{' '}
              <code className="font-mono-qc">claude.ai</code>、
              <code className="font-mono-qc">api.anthropic.com</code> 与控制台是否落在不同出口；IPv6 双栈或本地 DNS 解析是否落在受限地区；所属机房网段同 /24 邻居是否存在密集黑名单；以及近期出口 IP 是否在多国或机房段间频繁跳变。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              IPQC 将上述 9 项可验证维度整合为透明的 0–100 综合环境分与 5 档风控等级（每项扣分与硬上限均可逐条核对），详细算法可直接参阅{' '}
              <Link href="/methodology" className="font-semibold underline underline-offset-3">
                公开评分方法
              </Link>
              。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              客观区分「网页可观测信号」与「桌面 / 账号侧边界」
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              排查异常验证或风控拦截时，建议先借助本页确认所有网页侧可观测信号，再按需核对本机与账号侧因素：
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>网页可直接核验（本页覆盖）</strong>：三路径出口对比、4 个 Claude 核心域名实测、IP 类型与同 /24 污染、DNS/WebRTC/IPv6、时区与语言对齐、浏览器定位权限与自动化特征、本机 7 日出口稳定性，以及{' '}
                <Link href="/cli" className="font-semibold underline underline-offset-3">
                  网页 vs 终端出口联动
                </Link>
                ；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>本机与账号侧因素（网页不可见）</strong>：桌面端本地{' '}
                <code className="font-mono-qc">.claude/</code> 配置与会话缓存、操作系统级定位服务状态、账号注册与历史风控记录、发卡行与账单地址一致性。
              </li>
            </ul>
          </article>
        </div>

        <div className="mt-6">
          <h3 className="font-serif-qc m-0 mb-3 text-[16px] font-bold">
            Claude 综合环境检测常见问题
          </h3>
          <FaqAccordion items={CLAUDE_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
