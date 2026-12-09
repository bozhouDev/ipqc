import type { Metadata } from 'next';
import Link from 'next/link';
import { CliWorkbenchPageClient } from '@/components/cli/CliWorkbenchPageClient';
import { PageShell } from '@/components/layout/PageShell';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';

export const metadata: Metadata = {
  title: '网页 vs 终端出口对比（CLI 检测）',
  description:
    '生成 2 分钟内有效的只读 curl 对比命令，查看浏览器和终端访问 ipqc.cc 时是否使用了同一个出口 IP，排查 Claude Code / 命令行工具出口不一致问题。',
  alternates: {
    canonical: '/cli',
  },
};

const CLI_FAQS: FaqEntry[] = [
  {
    q: '为什么浏览器和终端访问同一个网站，出口 IP 会不一样？',
    a: '桌面浏览器通常会读取系统网络设置或浏览器自身设置，而终端里的 curl、Claude Code、Codex 等命令行工具往往只遵循当前 Shell 会话的环境变量或底层路由表。两者不同步时，就会出现浏览器和终端走了不同出口的情况。',
  },
  {
    q: '两边 IP 相同，能代表访问 Anthropic / OpenAI 也一定用这个 IP 吗？',
    a: '不一定。上方对比命令比较的是访问 ipqc.cc 时的出口 IP；如果你的网络按域名分流，访问 ipqc.cc 和访问 api.anthropic.com 可能落到不同线路。因此页面附带了只核对 Anthropic 接口响应的命令（401 代表到达认证层，403 代表被拒），方便交叉核对。',
  },
  {
    q: '运行这条对比命令会修改我的终端配置吗？',
    a: '不会。命令只发送一次只读 HTTP GET 请求，不下载也不执行任何远端脚本，临时令牌 2 分钟后自动失效。',
  },
  {
    q: '为什么在 VPS 上直接运行 curl ipqc.cc 返回的是纯文本？',
    a: '本站按客户端类型自动切换返回格式：浏览器访问显示完整网页，curl / wget 等命令行工具访问时直接输出纯文本报告，方便服务器快速自查。',
  },
];

export default function CliPage() {
  return (
    <PageShell>
      <section className="pt-5 pb-4 sm:pt-7 sm:pb-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="font-serif-qc m-0 text-[22px] leading-[1.22] font-bold tracking-[-0.02em] sm:text-[26px]">
              网页 vs 终端出口对比
            </h1>
            <p className="m-0 mt-1 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
              查清网页端和终端 CLI 访问本站时是否用了同一个出口 IP
            </p>
          </div>
          <Link
            href="/claude"
            className="text-[12.5px] font-medium underline underline-offset-4 transition-colors hover:text-[var(--ink-primary)]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            前往 Claude 专检 →
          </Link>
        </div>
      </section>

      <CliWorkbenchPageClient />

      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        aria-label="终端对比常见问题"
      >
        <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-semibold">常见问题</h2>
        <FaqAccordion items={CLI_FAQS} />
      </section>
    </PageShell>
  );
}
