import Link from 'next/link';
import { JsonLd } from '@/components/seo/JsonLd';
import { CompareTool } from '@/components/tools/CompareTool';
import { ToolShell, toolMetadata } from '@/components/tools/ToolPage';
import s from '@/components/tools/tools.module.css';

const title = 'IP 变化检测与网络前后对比 - 换网复测自动对照';
const description =
  '换网后复测，默认对照上一次有效自检，也可手动固定参照。自动比对公网 IP、网络归属、DNS 服务商、WebRTC 与多站分流，记录仅保存在本机浏览器。';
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
          <h2>如何选择对照？</h2>
          <p>
            默认和上次自检对比。如想长期对比同一条线路，可以点「固定本次」。站内切换可能复用最近 10
            分钟的结果。更换网络后，请主动重新检测。
          </p>
          <p>本机最多保留 30 次自检和 1 份固定对照。可在顶部「历史对比」中管理留档，清空历史时一起删除。</p>
          <h3>进一步排查</h3>
          <Link href="/ip-outbound-test">哪些网站的出口不同？</Link>
          <Link href="/cli">核对浏览器和终端</Link>
          <Link href="/claude#triage-cli">Claude Code 报错</Link>
        </aside>
      </div>
    </ToolShell>
  );
}
