import Link from 'next/link';
import { CompareTool } from '@/components/tools/CompareTool';
import { ToolShell, toolMetadata } from '@/components/tools/ToolPage';
import s from '@/components/tools/tools.module.css';

const title = 'IP 变化检测与网络前后对比';
const intro = '固定一次正常连接，切换 Wi-Fi 或遇到故障后重新检测。对比公网 IP、网络归属、DNS 服务商和分流变化，记录仅保存在本机。';
export const metadata = toolMetadata('compare', title, intro);

export default function Page() {
  return (
    <ToolShell id="compare" title={title} intro={intro}>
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
