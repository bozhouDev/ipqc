import type { Metadata } from 'next';
import Link from 'next/link';
import { ChatGptWorkbench } from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput } from '@/components/ui/theme-tokens';

interface ChatGptPageProps {
  searchParams: Promise<{ ip?: string | string[] }>;
}

export async function generateMetadata({
  searchParams,
}: ChatGptPageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const extracted = rawIp ? extractIpFromUserInput(rawIp)?.ip : null;

  if (extracted || (rawIp && rawIp.trim())) {
    return {
      title: `ChatGPT IP 专检 · ${extracted || rawIp!.trim()}`,
      description: `查看 ${extracted || rawIp!.trim()} 在 ChatGPT / OpenAI 网络层面的地区与纯净度诊断结果。`,
      robots: { index: false, follow: true },
      alternates: { canonical: '/chatgpt' },
    };
  }

  return {
    title: 'ChatGPT IP 检测与 OpenAI 网络信号排查',
    description:
      '检测当前出口访问 ChatGPT 与 OpenAI 的网络层状态：实测 api.openai.com/compliance/cookie_requirements 合规信号、chatgpt.com 出口、机房/VPN 特征与网页/App 识别差异。',
    alternates: { canonical: '/chatgpt' },
  };
}

const CHATGPT_FAQS: FaqEntry[] = [
  {
    q: 'api.openai.com/compliance/cookie_requirements 接口能说明什么？',
    a: '这是 OpenAI 对外公开的合规探测端点，用于判断访问者所在地区是否需要展示特定 Cookie 告知，同时在部分不受支持地区会直接返回地区受限响应。将其与 chatgpt.com/cdn-cgi/trace 看到的国家交叉验证，比只查静态 IP 归属库更贴近真实访问路径。',
  },
  {
    q: '为什么 ChatGPT 网页端和手机 App 端的网络表现可能不同？',
    a: '本页仅检测当前浏览器网络出口与合规接口响应。网页端与手机 App 可能走不同的系统网络出口，且移动端客户端存在独立的风控与账号侧校验逻辑，这些客户端内部状态无法从浏览器页面直接观测。',
  },
  {
    q: '机房 IP 为什么在纯净度上拿了 78 分，ChatGPT 栏仍标注「机房出口 / 机房段」？',
    a: '因为纯净度反映的是该 IP 是否存在恶意黑名单与重度邻居污染，而 OpenAI 对数据中心 ASN、商业 VPN 及高复用代理网段本身就会施加更严格的会话审查。我们将「接口已连通」的实测事实与「机房出口」属性并列呈现，既不污名化干净云主机，也不隐瞒机房段在 AI 平台上的风控差异。',
  },
  {
    q: 'ChatGPT IP 检测页会检测所谓的“降智”吗？',
    a: '不做“降智检测”。模型输出质量波动受提示词、服务端负载、账号等级与上下文长度等多重因素影响，纯网络层检测无法给出可复现的统计结论；本页聚焦在客观可验证的 IP 信誉、出口地区与合规响应上。',
  },
  {
    q: '如何把检测结果分享到评测帖或和上次节点做对比？',
    a: '点击结果卡底部的「复制 Markdown 评测卡」即可生成带纯净度、ASN 与平台网络层状态的论坛表格；点击顶栏「历史」则能直接对比切换节点前后的分差变化。',
  },
];

export default async function ChatGptPage({ searchParams }: ChatGptPageProps) {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const lookupIp = rawIp ? (extractIpFromUserInput(rawIp)?.ip ?? null) : null;

  return (
    <PageShell>
      <ChatGptWorkbench initialLookupIp={lookupIp} />

      {/* Differentiated SSR Diagnostic Guide for ChatGPT */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        aria-label="ChatGPT IP 检测与排查指南"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          ChatGPT 网络诊断：合规信号、机房敏感度与多端差异
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么同一出口在不同设备上的 ChatGPT 表现不同？
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              排查 ChatGPT 访问异常时，首先要区分「地区不支持」与「IP 信誉受限」两类完全不同的现象。前者通常直接受限于{' '}
              <code className="font-mono-qc">chatgpt.com</code> 边缘识别到的国家不在 OpenAI 服务覆盖列表内；而后者往往发生在明明位于美、日、新等支持地区，却频繁遭遇反复人机验证、报错或移动端无法登录。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              根据公开黑名单与 ASN 分类特征，后一类问题大多集中在三类高危源头：被商业 VPN 列表收录的共享出口、同 /24 网段内有大量扫描/爬虫邻居的公共 VPS 机房段，以及多库定位出现国家分歧的跨区广播 IP。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              ChatGPT 环境自查重点清单
            </h3>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>核对合规接口与 trace 国家是否一致</strong>：防止访问通用网站与访问 OpenAI 域名落在不同国家出口；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>留意同 /24 邻居污染度</strong>：即使单 IP 干净，高污染邻居段依然容易引发连坐挑战；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>检查 IPv6 双栈分流</strong>：部分网络 IPv4 走海外而 IPv6 走其他地区，可能造成地区识别抖动；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>保持客观认知</strong>：网络与 IP 检测只能诊断连接层健康度，账号风控仍与支付与使用行为密切相关。更多规则可参阅{' '}
                <Link href="/methodology" className="font-semibold underline underline-offset-3">
                  公开评分方法
                </Link>
                。
              </li>
            </ul>
          </article>
        </div>

        <div className="mt-6">
          <h3 className="font-serif-qc m-0 mb-3 text-[16px] font-bold">
            ChatGPT IP 检测常见问题
          </h3>
          <FaqAccordion items={CHATGPT_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
