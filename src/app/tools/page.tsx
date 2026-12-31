import Link from 'next/link';
import {
  ArrowUpRight,
  Building2,
  Cable,
  CodeXml,
  Database,
  Fingerprint,
  Globe2,
  History,
  House,
  ListChecks,
  Network,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Terminal,
  Waypoints,
  Zap,
} from 'lucide-react';
import { JsonLd } from '@/components/seo/JsonLd';
import { ToolShell, toolMetadata } from '@/components/tools/ToolPage';
import { tools } from '@/lib/tools/catalog';
import s from '@/components/tools/tools.module.css';

const title = 'IP 与网络检测工具箱 - 家宽、原生、黑名单与泄露查询';
const description =
  'IPQC 网络检测工具箱：涵盖家宽住宅、原生广播、DNSBL 黑名单与 VPS 验收，多站出口、IPv6 与 WebRTC/DNS 泄露测试，以及变化对比、AI 与终端排查、基准与卡片。';
const intro =
  '按当前需求选对应入口：核验一个公网 IP 的网络资质与黑名单、检查当前浏览器的出口分流与泄露、排查 AI 服务或终端差异，或查看公开评分基准。';
export const metadata = toolMetadata('tools', title, description, {
  keywords: [
    '网络检测工具',
    'IP 检测工具箱',
    '家宽 IP 检测',
    '原生 IP 检测',
    'IP 黑名单查询',
    'WebRTC 泄露检测',
    'DNS 泄露检测',
    'IPv6 检测',
    'IP 变化对比',
  ],
});

const groups = [
  {
    name: '核验一个 IP',
    items: [
      ['residential-ip-check', House, '商家说是家宽，证据够吗？'],
      ['native-ip-check', Globe2, '登记和定位在哪个地区？'],
      ['ip-blacklist-check', ListChecks, '具体命中了哪些名单？'],
      ['vps-ip-check', Building2, '新服务器的交付信息相符吗？'],
    ],
  },
  {
    name: '检查这条线路',
    items: [
      [
        'network-boost',
        Zap,
        '先测网络慢在哪、打透明体检分，再按步骤或交给 AI 提速',
        '网络体检与提速',
      ],
      [
        'browser-fingerprint-test',
        ScanSearch,
        '纯本地免授权侧写设备、字体与两地时差，同步核对 IP 纯净度与泄露',
        '网站眼中的你（浏览器指纹）',
      ],
      ['ip-outbound-test', Waypoints, '各站看到的是同一个出口吗？'],
      ['ipv6-test', Network, 'IPv4 和 IPv6 分别从哪里出去？'],
      ['webrtc-leak-test', Fingerprint, '浏览器暴露了其他公网地址吗？'],
      ['dns-leak-test', Database, '哪些服务器在解析域名？'],
    ],
  },
  {
    name: '排查使用异常',
    items: [
      ['compare', History, '和上次正常时相比，哪里变了？', '网络变化对比'],
      ['claude', Sparkles, '核对网页、终端和具体报错', 'Claude IP 检测'],
      ['chatgpt', CodeXml, '检查网页和 Codex 的网络路径', 'ChatGPT IP 检测'],
      ['codex', Terminal, '实测 api.openai.com 分流、终端出口一致与 5 类报错归因', 'Codex IP 检测'],
      ['gemini', Globe2, '区分网页、API 和双栈差异', 'Gemini IP 检测'],
      ['tiktok-ip-check', Globe2, '本机环境自查与买前代理 IP 验货，透明呈现扣分账单与住宅核验', 'TikTok IP 检测'],
      ['muse', Globe2, 'Meta Muse 开放地区快照对照、本机环境自查与买前代理 IP 验货', 'Muse IP 检测'],
      ['cli', Terminal, '核对浏览器与终端出口', '终端对比'],
      ['', ScanSearch, '查看信誉、归属与逐项扣分', 'IP 纯净度检测'],
    ],
  },
  {
    name: '复核结果与分享',
    items: [
      ['benchmarks', ShieldCheck, '查看固定样本的回归结果', '评分基准测试'],
      ['card', Cable, '生成可嵌入网页的 IP 信息卡', '访客 IP 卡片'],
    ],
  },
] as const;

export default function Page() {
  const allItems = groups.flatMap((g) =>
    g.items.map((item) => {
      const [key, , detail] = item;
      const name = item.length === 4 ? item[3] : tools[item[0]].name;
      return {
        name,
        detail,
        url: key ? `https://ipqc.cc/${key}` : 'https://ipqc.cc/',
      };
    }),
  );

  return (
    <ToolShell id="tools" title={title} intro={intro}>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'CollectionPage',
              '@id': 'https://ipqc.cc/tools#collection',
              name: title,
              description,
              url: 'https://ipqc.cc/tools',
              inLanguage: 'zh-CN',
              isPartOf: { '@id': 'https://ipqc.cc/#website' },
              publisher: { '@id': 'https://ipqc.cc/#organization' },
              mainEntity: { '@id': 'https://ipqc.cc/tools#list' },
            },
            {
              '@type': 'ItemList',
              '@id': 'https://ipqc.cc/tools#list',
              name: 'IPQC 网络与 IP 检测工具清单',
              numberOfItems: allItems.length,
              itemListElement: allItems.map((item, idx) => ({
                '@type': 'ListItem',
                position: idx + 1,
                name: item.name,
                description: item.detail,
                url: item.url,
              })),
            },
          ],
        }}
      />
      <section className={s.group} aria-labelledby="tools-scene-guide">
        <h2 id="tools-scene-guide">按场景选工具</h2>
        <p style={{ margin: '8px 0 0', color: 'var(--ink-secondary)', fontSize: 14, lineHeight: 1.8 }}>
          刚拿到新线路或服务器时，先从「核验一个 IP」检查网络角色、RIR 登记国、DNSBL 名单与同网段邻居；遇到特定网页异常或跨区问题，用「检查这条线路」核对多站出口、IPv6 双栈及 WebRTC/DNS 回显；需要定位大模型接口或命令行差异时，进入「排查使用异常」对比网页、终端或上次正常基线；复查评分口径与可分享展示，则可查看公开基准样本与访客卡片。
        </p>
      </section>
      {groups.map((g) => (
        <section className={s.group} key={g.name}>
          <h2>{g.name}</h2>
          <div className={s.directory}>
            {g.items.map((item) => {
              const [key, Icon, detail] = item;
              const label = item.length === 4 ? item[3] : tools[item[0]].name;
              return (
                <Link key={key} href={'/' + key} prefetch={false}>
                  <Icon size={21} />
                  <span>
                    <strong>{label}</strong>
                    <small>{detail}</small>
                  </span>
                  <ArrowUpRight size={16} />
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </ToolShell>
  );
}
