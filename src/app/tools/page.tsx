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
} from 'lucide-react';
import { ToolShell, toolMetadata } from '@/components/tools/ToolPage';
import { tools } from '@/lib/tools/catalog';
import s from '@/components/tools/tools.module.css';

const title = '网络检测工具';
const intro = '查一个地址，排查当前网络，或者复测上次正常的线路。';
export const metadata = toolMetadata('tools', title, intro);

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
      ['gemini', Globe2, '区分网页、API 和双栈差异', 'Gemini IP 检测'],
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
  return (
    <ToolShell id="tools" title={title} intro={intro}>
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
