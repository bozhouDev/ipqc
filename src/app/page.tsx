import type { Metadata } from 'next';
import Link from 'next/link';
import { InspectionWorkbench } from '@/components/inspector/InspectionWorkbench';
import { PageShell } from '@/components/layout/PageShell';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput, getTierMeta } from '@/components/ui/theme-tokens';
import { SCORING_TIERS } from '@/lib/scoring/rules-metadata';

interface HomePageProps {
  searchParams: Promise<{ ip?: string | string[] }>;
}

function extractLookupIp(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  return extractIpFromUserInput(value)?.ip ?? null;
}

export async function generateMetadata({
  searchParams,
}: HomePageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const hasIpParam = Boolean(rawIp && rawIp.trim().length > 0);

  if (hasIpParam) {
    const cleanIp = rawIp!.trim();
    return {
      title: `IP 纯净度查询 ${cleanIp}`,
      description: `查看 ${cleanIp} 的 IP 纯净度分值、家宽/机房类型、原生/广播研判、同 /24 邻居污染与公开风险信号来源。`,
      robots: {
        index: false,
        follow: true,
      },
      alternates: {
        canonical: '/',
      },
    };
  }

  return {
    title: 'IP 纯净度检测 · 中文 IP 风险与网络环境质检报告',
    description:
      '打开即测的中文 IP 纯净度检测站：全透明公开评分算法、零广告免人机验证，一眼看清 IP 干不干净、家宽还是机房、原生/广播、同 /24 邻居污染、WebRTC/时区/中文痕迹与三大 AI 平台网络层状态。',
    alternates: {
      canonical: '/',
    },
  };
}

const HOME_FAQS: FaqEntry[] = [
  {
    q: '什么是 IP 纯净度？为什么纯净度分数不能只看单一来源？',
    a: 'IP 纯净度用来衡量一个公网 IP 在公开威胁情报库、黑名单、匿名代理名单及同 /24 网段邻居中的历史信誉表现。单靠一个黑名单或只查机房属性极易误判：例如有些企业云段本身并无滥用，而部分热门 VPS 的同网段却有数十个扫描主机。IPQC 综合多份公开合规离线库与硬上限规则，并把每一笔扣分写清来源。',
  },
  {
    q: '显示「地区可访问」就代表账号一定安全吗？',
    a: '不代表。全站所有 AI 平台标签严格限定为「地区可访问 / IP 有风险 / 地区不支持 / 测不到」，只反映当前网络与 IP 层面的实时信号；账号注册历史、验证记录、绑卡支付渠道以及后续使用行为均不在网络检测覆盖范围内。',
  },
  {
    q: '为什么 IP 纯净度拿了 80+ 分，Claude 依然提示「接口已连通 · 机房出口」？',
    a: '因为我们故意将「IP 本身干不干净」与「AI 平台风控敏感度」拆开。一台没有滥用记录的云厂商机房 IP 纯净度可以达到 80～86 分（纯净 · 低风险），实测接口也能正常连通认证层；但它仍属于数据中心 ASN，比普通住宅家宽更容易触发人机验证，因此平台栏会如实标为「接口已连通 · 机房出口」。',
  },
  {
    q: '浏览器本地检测会上传我的指纹或国内 IP 吗？',
    a: '不会。WebRTC、系统时区、首选语言和本地检测历史全部只在你的浏览器本地计算与保存，绝不回传服务器。服务端仅在查询公网 IP 信誉时按网段/单 IP 规则做短期缓存；匿名回报也只在你主动点击按钮时才会记录当前会话的出口 IP。',
  },
  {
    q: '原生 IP 和广播 IP 是怎么判定的？登记国一致就一定是原生吗？',
    a: '我们通过全球五大区域互联网注册机构（RIR）每日发布的离线 delegated 登记文件，比对 IP 段的初始登记国家与多地理库定位国家。两者不同时大概率属于跨区广播或租赁段；但必须注意，登记国与定位国一致并不等于绝对原生，部分跨国托管商或云厂商也会在当地注册并使用托管段。',
  },
  {
    q: '为什么国内 STUN 看到了国内公网 IP，这是严重泄露吗？',
    a: '不一定代表系统整体失效，它通常是网络分流规则让国内域名直连造成的正常现象。但当浏览器未限制 WebRTC 候选地址策略时，如果海外页面调用特定 STUN 节点，仍可能读取到额外公网候选 IP。我们分别列出国外与国内 STUN 实测结果，方便你快速定位成因。',
  },
  {
    q: '为什么有些 IP 不出总分，而是显示「证据不足」？',
    a: '这是 IPQC 坚持的中立原则之一：当独立信号源返回数量低于阈值（例如内网/保留地址或刚启用缺少历史记录的冷门 IPv6 段）时，我们绝不把“没查到信息”强行包装成 100 分安全，而是如实标注「证据不足」并列出已收集到的客观事实。',
  },
];

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const lookupIp = extractLookupIp(params.ip);

  return (
    <PageShell>
      <InspectionWorkbench
        heading="IP 纯净度检测"
        subheading="算法公开 · 免登录 · 查清出口 IP 信誉、分流落点与三大 AI 平台网络状态"
        initialLookupIp={lookupIp}
        showSearchBar
      />

      {/* ==================== Third Screen: Concise SSR Reading Guide & Collapsed FAQ ==================== */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        id="guide"
        aria-label="IP 纯净度检测指南与常见问题"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[19px]">
            怎么读懂这份 IP 纯净度报告
          </h2>
          <Link
            href="/methodology"
            className="text-[12.5px] font-semibold underline underline-offset-4"
            style={{ color: 'var(--ink-secondary)' }}
          >
            查看完整公开评分算法 →
          </Link>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Card 1: Six-tier purity & risk legend synced directly from SCORING_TIERS */}
          <article className="panel-surface p-5">
            <h3 className="font-serif-qc m-0 mb-2 text-[15.5px] font-bold">
              六档纯净度与风控速查（纯净度 + 风控值 = 100）
            </h3>
            <p
              className="m-0 mb-3 text-[12.5px] leading-[1.68]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              纯净度越高越干净，对应风控值越低越安全；总分综合黑名单、同网段邻居污染、匿名网络与网络类型并设硬上限，每笔扣分均可在上方账单核对来源。
            </p>
            <div className="grid gap-1.5">
              {SCORING_TIERS.map((tier) => {
                const visual = getTierMeta(tier.grade);
                return (
                  <div
                    key={tier.grade}
                    className="flex flex-col gap-1 rounded-lg px-2.5 py-2 text-[12px] sm:grid sm:grid-cols-[118px_118px_1fr] sm:items-center sm:gap-2.5"
                    style={{ background: 'var(--bg-elevated)' }}
                  >
                    <div className="flex items-center gap-1.5 whitespace-nowrap">
                      <code
                        className="font-mono-qc tabular-nums-qc font-bold"
                        style={{ color: visual.toneVar }}
                      >
                        {tier.range}
                      </code>
                      <span
                        className="font-mono-qc tabular-nums-qc text-[10.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        风控 {tier.riskRange}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 whitespace-nowrap">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: visual.vividVar }}
                      />
                      <strong style={{ color: 'var(--ink-primary)' }}>{tier.label}</strong>
                      {tier.riskLabel !== tier.label ? (
                        <span
                          className="text-[11px]"
                          style={{ color: visual.toneVar }}
                        >
                          · {tier.riskLabel}
                        </span>
                      ) : null}
                    </div>
                    <span style={{ color: 'var(--ink-secondary)' }}>{tier.description}</span>
                  </div>
                );
              })}
            </div>
          </article>

          {/* Card 2: Practical Reading Guide (Concrete Example + Next Steps) */}
          <article className="panel-surface p-5">
            <h3 className="font-serif-qc m-0 mb-2 text-[15.5px] font-bold">
              为什么干净云机房能拿 85 分，AI 平台会标「接口已连通 · 机房出口」？
            </h3>
            <p
              className="m-0 mb-2.5 text-[12.5px] leading-[1.7]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              举个常见例子：一台刚开的 AWS / Google Cloud 主机本身没有恶意记录，纯净度分可以达到{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>85 分（纯净 · 低风险）</strong>
              ，且实测可直连官方接口；但它属于数据中心机房 ASN，在 Claude、ChatGPT、Gemini 的网络风控眼里依然比普通家宽更容易触发人机验证。因此我们故意把「IP 自身纯净度」和「AI 平台实测连通与出口属性」拆开显示，既不误报高危，也不隐瞒机房特征。
            </p>
            <p
              className="m-0 mb-2.5 text-[12.5px] leading-[1.7]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              实际排查时建议按顺序看三件事：先看出口 IP 是否命中黑名单、商业 VPN 或高污染邻居段；再看多站出口对照表里访问本站、AI 站点与 WebRTC 是否走了不同地址；最后按需要核对{' '}
              <Link href="/claude" className="font-semibold underline underline-offset-3">
                Claude
              </Link>
              、
              <Link href="/chatgpt" className="font-semibold underline underline-offset-3">
                ChatGPT
              </Link>
              、
              <Link href="/gemini" className="font-semibold underline underline-offset-3">
                Gemini
              </Link>{' '}
              专页或{' '}
              <Link href="/cli" className="font-semibold underline underline-offset-3">
                网页 vs 终端出口对比
              </Link>
              。
            </p>
            <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              所有检测均以客观网络信号为准；若发现某个 IP 分类或地区有误，欢迎直接前往{' '}
              <Link href="/corrections" className="underline underline-offset-3">
                误判纠错页
              </Link>{' '}
              提交校准样本。
            </p>
          </article>
        </div>

        {/* 7 SSR FAQ Accordions (collapsed by default to reduce scroll fatigue; full SSR HTML kept for SEO) */}
        <div className="mt-6">
          <h3 className="font-serif-qc m-0 mb-3 text-[15.5px] font-bold">常见问题（FAQ）</h3>
          <FaqAccordion items={HOME_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
