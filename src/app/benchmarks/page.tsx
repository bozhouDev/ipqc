import type { Metadata } from 'next';
import Link from 'next/link';
import { JsonLd } from '@/components/seo/JsonLd';
import { ToolShell, toolMetadata } from '@/components/tools/ToolPage';
import { CLEAN_BACKBONE_SCORE, SCORING_CONSTANTS } from '@/lib/scoring/rules-metadata';
import data from '@/lib/tools/benchmark.json';
import s from '@/components/tools/tools.module.css';

const title = 'IP 纯净度评分基准测试 - 68 组公开样本分类与区间核验';
const intro =
  '用 68 条覆盖住宅宽带、移动蜂窝、云机房、骨干转接、商业 VPN 与匿名出口的公开样本，按日核验 IP 纯净度分类与预期分数区间，附脱敏对照样例与开源复算说明。';

export const metadata: Metadata = {
  ...toolMetadata('benchmarks', title, intro),
  keywords: [
    'IP纯净度基准测试',
    'IP评分标准',
    'IP样本回归测试',
    '住宅IP基准',
    '机房IP评分',
    'ipqc',
  ],
};

const labels: Record<keyof typeof data.groups, string> = {
  residential: '住宅宽带',
  infrastructure: '网络基础设施',
  mobile: '移动网络',
  datacenter_clean: '低风险机房',
  datacenter_dirty: '有滥用记录的机房',
  proxy_airport: '共享代理',
  vpn: 'VPN',
  tor: 'Tor',
  blacklist_high: '高风险名单',
  dns_cdn: '公共 DNS 与 CDN',
  restricted_residential: '特定地区住宅宽带',
  private_relay: '私密转发',
  backbone_transit: '骨干转接',
  small_isp: '中小运营商',
};

const REPRESENTATIVE_SAMPLES = [
  {
    kind: 'Comcast 家宽',
    sample: '73.158.x.x',
    result: '住宅宽带 · 100 分（极度纯净）',
    note: '无扣分（Spamhaus ZEN 仅作邮件策略提示）',
  },
  {
    kind: 'T-Mobile 移动蜂窝',
    sample: '172.58.x.x',
    result: '移动网络 · 94 分（极度纯净）',
    note: '移动 CGNAT -6',
  },
  {
    kind: 'AWS 云机房',
    sample: '52.95.110.1',
    result: '低风险机房 · 85 分（纯净）',
    note: '云机房段 -15，实时与离线黑名单均未命中',
  },
  {
    kind: 'NTT 骨干转接',
    sample: 'AS2914',
    result: `骨干转接 · ${CLEAN_BACKBONE_SCORE} 分（极度纯净）`,
    note: `骨干转接 ${SCORING_CONSTANTS.backboneTransit.delta}，无其他扣分，未判为家宽`,
  },
  {
    kind: '商业 VPN 出口',
    sample: '146.70.116.1',
    result: 'VPN · 54 分（偏杂）',
    note: '商业 VPN -26、机房 -15、跨国广播 -5',
  },
  {
    kind: 'Tor 匿名出口',
    sample: '192.42.x.x',
    result: 'Tor · 0 分（极高风险）',
    note: 'Tor 出口与多源威胁情报叠加触发硬上限归零',
  },
  {
    kind: 'Cloudflare Anycast',
    sample: '1.1.1.1',
    result: '公共 DNS 与 CDN · 基础设施特例',
    note: '全球多地 PoP 同时公告，不套用单一城市原生判定',
  },
] as const;

const BENCHMARK_DATASET_LD = {
  '@context': 'https://schema.org',
  '@type': 'Dataset',
  name: title,
  description: intro,
  url: 'https://ipqc.cc/benchmarks',
  inLanguage: 'zh-CN',
  dateModified: data.runDate,
  temporalCoverage: data.dataDate,
  isAccessibleForFree: true,
  license: 'https://ipqc.cc/terms',
  creator: { '@id': 'https://ipqc.cc/#organization' },
  keywords: [
    'IP 纯净度基准测试',
    'IP 分类与预期分数区间',
    '住宅 IP 与机房样本',
    'IPQC',
  ],
  variableMeasured: ['IP network type classification', '0-100 purity score range'],
};

export default function Page() {
  return (
    <ToolShell id="benchmarks" title={title} intro={intro}>
      <JsonLd data={BENCHMARK_DATASET_LD} />
      <div className={s.columns}>
        <div className="space-y-6">
          <section className={s.panel}>
            <h2>
              {data.total} 条固定样本 · {Object.keys(data.groups).length} 类网络
            </h2>
            <p className={s.time}>
              测试 {data.runDate}　数据 {data.dataDate}　固定样本 {data.total} 条
            </p>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>样本类型</th>
                  <th>分类符合</th>
                  <th>分数在预期区间</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(data.groups).map(([key, row]) => (
                  <tr key={key}>
                    <th>{labels[key as keyof typeof labels]}</th>
                    <td>
                      {row.type} / {row.total}
                    </td>
                    <td>
                      {row.score} / {row.total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className={s.panel}>
            <h2>典型网络类型脱敏对照样例</h2>
            <p className={s.advice}>
              住宅、移动与个体出口按 <code>a.b.x.x</code> 脱敏展示；公有云、骨干 ASN 与公共 DNS
              为公开网络基础设施。所有样例仅反映网络层可核查信号，不担保第三方平台或账号风控结果。
            </p>
            <div className="overflow-x-auto">
              <table className={s.table} style={{ tableLayout: 'auto' }}>
                <thead>
                  <tr>
                    <th>网络类型</th>
                    <th>脱敏样例</th>
                    <th>分类与典型得分</th>
                    <th>扣分与核对依据</th>
                  </tr>
                </thead>
                <tbody>
                  {REPRESENTATIVE_SAMPLES.map((item) => (
                    <tr key={item.sample}>
                      <th>{item.kind}</th>
                      <td>
                        <code>{item.sample}</code>
                      </td>
                      <td>{item.result}</td>
                      <td>{item.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className={s.panel}>
            <h2>为什么不同工具的评分存在差异与开源复算方式</h2>
            <p className={s.advice}>
              不同检测站点口径不同：偏重历史欺诈反馈的工具对干净云机房往往给出 0
              分欺诈风险，而 IPQC 把商业机房归属、骨干转接、跨国广播与多源黑名单逐项拆开计分，并在结果页公开每一笔扣分出处。
            </p>
            <p className={s.advice}>
              本页汇总数据可通过开源仓库脚本 <code>scripts/benchmark-summary.ts</code>{' '}
              读取离线数据快照与固定样本集重新汇总到 <code>src/lib/tools/benchmark.json</code>{' '}
              复算核对，对外只公开分组通过计数，不暴露家庭宽带原始样本地址。
            </p>
          </section>
        </div>

        <aside className={s.aside}>
          <h2>这组数据能说明什么？</h2>
          <p>
            同一批地址用于日常规则校准与红线回归。分类只需落在样本允许的类型集合内，分数只需落在预设区间内。小样本分组、名单变动与边界案例都会影响单组表现。
          </p>
          <p>
            这里没有独立盲测，也不评估实时在线名单、浏览器泄露或任何平台的账号风险。如需阅读英文版本或向海外团队分享，可访问下方英文基准测试页面。
          </p>
          <h3>核对结果与相关入口</h3>
          <Link href="/en/benchmarks">English benchmark audit</Link>
          <Link href="/guides/ip-purity-score-levels">看 7 类样例的扣分明细</Link>
          <Link href="/methodology">评分规则与数据源</Link>
          <Link href="/residential-ip-check">住宅 IP 四关验收</Link>
          <Link href="/vps-ip-check">VPS IP 新机质量验收</Link>
          <Link href="/corrections">提交纠错</Link>
        </aside>
      </div>
    </ToolShell>
  );
}
