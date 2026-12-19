import type { Metadata } from 'next';
import Link from 'next/link';
import { CorrectionForm } from '@/components/corrections/CorrectionForm';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { ContactEmail } from '@/components/ui/ContactEmail';
import { extractIpFromUserInput } from '@/components/ui/theme-tokens';

interface CorrectionsPageProps {
  searchParams: Promise<{ ip?: string | string[] }>;
}

const PAGE_TITLE = '公开纠错与误判提交';
const PAGE_DESCRIPTION =
  '向 IPQC 提交 IP 归属地、网络类型或纯净度评分误判样本，并查看每一笔经核实的算法与数据集校准公开记录。';

const BASE_METADATA: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: ['ip误判纠错', 'ip归属地纠错', 'ip纯净度校准', 'ip类型反馈', 'ipqc'],
  alternates: {
    canonical: '/corrections',
  },
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/corrections',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: `${PAGE_TITLE} | IPQC`,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: `${PAGE_TITLE} | IPQC`,
      },
    ],
  },
};

export async function generateMetadata({
  searchParams,
}: CorrectionsPageProps): Promise<Metadata> {
  const params = await searchParams;
  if (params.ip !== undefined) {
    return {
      ...BASE_METADATA,
      robots: {
        index: false,
        follow: true,
      },
      alternates: {
        canonical: '/corrections',
      },
    };
  }

  return BASE_METADATA;
}

const CORRECTIONS_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/corrections#breadcrumb',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: '首页',
          item: 'https://ipqc.cc/',
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: PAGE_TITLE,
          item: 'https://ipqc.cc/corrections',
        },
      ],
    },
    {
      '@type': 'WebPage',
      '@id': 'https://ipqc.cc/corrections#webpage',
      name: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/corrections',
      inLanguage: 'zh-CN',
      dateModified: '2026-12-09',
      breadcrumb: {
        '@id': 'https://ipqc.cc/corrections#breadcrumb',
      },
      isPartOf: {
        '@id': 'https://ipqc.cc/#website',
      },
      publisher: {
        '@id': 'https://ipqc.cc/#organization',
      },
    },
  ],
};

const CALIBRATION_LOGS = [
  {
    id: 'COR-2026-006',
    date: '2026-12-09',
    status: '已修正',
    topic: '缺少家庭接入实证的运营商 ISP 段收紧家宽判定并引入 PTR 正向回验',
    detail:
      '复核地区性及中小型运营商（ISP）网段发现，仅凭 ASN 类别为 isp 且角色为空/stub 就默认判为「住宅家宽」，容易把托管专线、企业带宽或代理托管段误判成家宽；同时未经回验的 PTR 反向域名也可能存在伪造。现已引入「运营商网络 · 未确认家宽」（-4 分，保留单家邮件策略 DNSBL 豁免），仅当命中已核实家宽白名单、access_provider 角色或通过 Cloudflare DoH PTR 正向 A/AAAA 回验与运营商域名归属校验时才确认为住宅家宽，并在报告事实表直接展示网络类型判定依据。',
  },
  {
    id: 'COR-2026-005',
    date: '2026-12-09',
    status: '已修正',
    topic: '纯骨干转接 ASN（NTT/Level 3/Cogent 等）与泛化关键字误判为住宅家宽',
    detail:
      '在 62 组实测基准样本复核中发现，AS2914/AS3356/AS174/AS6461/AS3257/AS1299 等纯 Tier-1 骨干网在 ipverse 中标注为 isp，叠加泛化关键字（NTT/TELECOM/FIBER/BROADBAND/CABLE）后被误判为住宅家宽；同时 NTT Plala (AS4713) 因机构名含 DOCOMO 被关键字误判为移动网络，且 218.2.2.2/202.175.3.8 为运营商 DNS 解析器。现已校准判定口径：独立识别纯骨干转接网段为「骨干网」（当时扣 15 分，2026-12-19 起调整为扣 6 分），重排白名单与关键字优先级，收窄住宅关键字并限定单家 DNSBL 豁免仅适用于接入网段的邮件策略列表。',
  },
  {
    id: 'COR-2026-004',
    date: '2026-12-09',
    status: '已修正',
    topic: '同城带括号子区名称被误判为「多库地理分歧」与单库口径修正',
    detail:
      '部分地理库返回带行政子区后缀的城市名（例如 Los Angeles (Downtown Los Angeles)），导致同城地址被误报「各库有分歧」。现已在评分与展示口径中对括号子区与常见区县后缀做归一化处理，并明确区分「仅 1 个地理源」「同国城市细粒度差异」「国家定位分歧」三种状态。',
  },
  {
    id: 'COR-2026-003',
    date: '2026-12-09',
    status: '已修正',
    topic: 'Cloudflare / Google 全球 Anycast 公共 DNS 被误报为 DNS 泄露',
    detail:
      '用户出口在日本或美国时，系统使用 1.1.1.1 或 8.8.8.8 Anycast 递归解析可能返回就近 PoP 节点 IP。现已在 DNS 泄露探针中识别主流全球 Anycast 公共 DNS，避免将正常公共递归解析误判为严重泄露。',
  },
  {
    id: 'COR-2026-002',
    date: '2026-12-09',
    status: '已修正',
    topic: 'Bitwire 入站扫描列表范围过大导致干净住宅 IP 偶发误伤',
    detail:
      '在 53 组基准 IP 校准中发现，将 Bitwire 入站（inbound）与出站（outbound）混用会对部分正常住宅段产生误报。现已将高置信出站威胁与入站规则分层处理，并对干净住宅宽带复测通过。',
  },
  {
    id: 'COR-2026-001',
    date: '2026-12-09',
    status: '已修正',
    topic: 'Apple Private Relay 被通用机房库误判为高危数据中心',
    detail:
      '早期通用云网段库将部分 Apple Private Relay 出口段归类为普通机房，导致使用 Safari 私密转发的普通用户被扣过多分数。现已引入 Apple 官方 egress CSV 做专项识别与豁免，仅作轻量共享中继提示（86 分 纯净），不按恶意机房处理。',
  },
];

export default async function CorrectionsPage({ searchParams }: CorrectionsPageProps) {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const initialIp = rawIp ? (extractIpFromUserInput(rawIp)?.ip ?? rawIp.trim()) : '';

  return (
    <PageShell>
      <JsonLd data={CORRECTIONS_JSON_LD} />
      <div className="mx-auto max-w-[780px] py-6">
        <nav aria-label="面包屑" className="mb-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          <ol className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
            <li>
              <Link
                href="/"
                className="transition-colors hover:text-[var(--ink-primary)] hover:underline hover:underline-offset-3"
                style={{ color: 'var(--ink-secondary)' }}
              >
                首页
              </Link>
            </li>
            <li aria-hidden="true">&gt;</li>
            <li className="font-medium" style={{ color: 'var(--ink-primary)' }} aria-current="page">
              {PAGE_TITLE}
            </li>
          </ol>
        </nav>

        <div className="mb-6">
          <div
            className="font-mono-qc mb-1.5 text-[11px] font-semibold tracking-[0.06em] uppercase"
            style={{ color: 'var(--ink-muted)' }}
          >
            PUBLIC CORRECTIONS & CALIBRATION LOG
          </div>
          <h1 className="font-serif-qc m-0 text-[24px] leading-[1.25] font-bold sm:text-[28px]">
            误判纠错与公开校准记录
          </h1>
          <p
            className="m-0 mt-2 text-[13.5px] leading-[1.72]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            任何 IP 评分模型都无法保证零误判。发现类型、地区或黑名单偏差时，可以直接在下方提交线索；凡经核实的规则修订都会公开记入本页，绝不接受付费调分或私下开白名单。
          </p>
        </div>

        {/* Interactive Correction Form */}
        <section
          className="panel-surface mb-6 p-5"
          style={{ background: 'var(--bg-elevated)' }}
          aria-label="提交误判纠错"
        >
          <h2 className="font-serif-qc m-0 mb-3 text-[16px] font-bold">
            提交 IP 类型 / 地区误判线索
          </h2>
          <CorrectionForm initialIp={initialIp} />
          <p
            className="m-0 mt-3.5 border-t pt-3 text-[12.5px] leading-[1.68]"
            style={{
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-muted)',
            }}
          >
            如需附带截图、注册局证明或提交批量网段纠错说明，也可以直接发邮件至{' '}
            <ContactEmail subject="IPQC 误判纠错补充材料" />。
          </p>
        </section>

        {/* Calibration & Correction Records */}
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-serif-qc m-0 text-[16px] font-bold">已核实的公开校准记录</h2>
          <span className="font-mono-qc text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            共 {CALIBRATION_LOGS.length} 条
          </span>
        </div>

        <div className="space-y-3.5">
          {CALIBRATION_LOGS.map((item) => (
            <article key={item.id} className="panel-surface p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="font-mono-qc text-[11.5px] font-bold"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {item.id}
                  </span>
                  <span
                    className="rounded-full px-2 py-0.5 text-[11px] font-bold"
                    style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
                  >
                    {item.status}
                  </span>
                </div>
                <time className="font-mono-qc text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {item.date}
                </time>
              </div>
              <h3 className="font-serif-qc m-0 mt-2 text-[15.5px] font-bold">{item.topic}</h3>
              <p
                className="m-0 mt-1.5 text-[13px] leading-[1.7]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {item.detail}
                {item.id === 'COR-2026-005' ? (
                  <>
                    {' '}
                    完整样本与 16 个纯骨干 ASN 拆解见{' '}
                    <Link
                      href="/guides/fake-residential-backbone-ip"
                      className="font-semibold underline underline-offset-3"
                    >
                      假家宽与骨干网 IP 实证
                    </Link>
                    。
                  </>
                ) : null}
              </p>
            </article>
          ))}
        </div>

        <div className="mt-6 text-[12.5px]">
          <Link href="/methodology" className="font-semibold underline underline-offset-4">
            ← 返回查看完整评分方法
          </Link>
        </div>
      </div>
    </PageShell>
  );
}
