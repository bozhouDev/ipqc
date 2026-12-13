import Link from 'next/link';
import { JsonLd } from '@/components/seo/JsonLd';
import { CompareTool } from '@/components/tools/CompareTool';
import { ToolShell, toolMetadata } from '@/components/tools/ToolPage';
import s from '@/components/tools/tools.module.css';

const title = 'IP 变化检测与网络前后对比 - 固定正常状态一键复测';
const description =
  '固定一次正常连接作为对照基线，换网或报错后一键复测并只看变化。自动比对公网 IP、网络归属、DNS 服务商、WebRTC 与多站分流，记录仅保存在本机浏览器。';
export const metadata = toolMetadata('compare', title, description, {
  keywords: ['IP 变化检测', '网络前后对比', 'IP 对比工具', '分流变化排查', 'DNS 变化检测'],
});

export default function Page() {
  return (
    <ToolShell id="compare" title={title} intro={description}>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'WebApplication',
          name: title,
          description,
          applicationCategory: 'UtilitiesApplication',
          operatingSystem: 'Any',
          url: 'https://ipqc.cc/compare',
          inLanguage: 'zh-CN',
          isAccessibleForFree: true,
          offers: {
            '@type': 'Offer',
            price: '0',
            priceCurrency: 'CNY',
          },
          isPartOf: { '@id': 'https://ipqc.cc/#website' },
          provider: { '@id': 'https://ipqc.cc/#organization' },
        }}
      />
      <div className={s.columns}>
        <CompareTool />
        <aside className={s.aside}>
          <h2>什么时候该固定？</h2>
          <p>
            在目标服务正常时保存一次。站内切换可能复用最近 10
            分钟的结果。更换网络后，请主动重新检测。
          </p>
          <p>固定记录仅保留一份，存放在当前浏览器。清空质检历史时会一起删除。</p>
          <h3>进一步排查</h3>
          <Link href="/ip-outbound-test">哪些网站的出口不同？</Link>
          <Link href="/cli">核对浏览器和终端</Link>
          <Link href="/claude#triage-cli">Claude Code 报错</Link>
        </aside>
      </div>
    </ToolShell>
  );
}
