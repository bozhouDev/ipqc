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
      title: `ChatGPT 综合环境与 IP 专检 · ${extracted || rawIp!.trim()}`,
      description: `查看 ${extracted || rawIp!.trim()} 在 ChatGPT / OpenAI 网络层面的地区合规性、机房敏感度与综合环境风控诊断结果。`,
      robots: { index: false, follow: true },
      alternates: { canonical: '/chatgpt' },
    };
  }

  return {
    title: 'ChatGPT 综合环境检测与 OpenAI 风控信号排查',
    description:
      '检测当前网络访问 ChatGPT、OpenAI API 与 Codex 的综合环境风控状态：实测 chatgpt.com（Cloudflare）与 api.openai.com（Azure）分流、机房/VPN/邻居污染对 Turnstile 的影响、9 维环境核查与终端出口联动对比。',
    alternates: { canonical: '/chatgpt' },
  };
}

const CHATGPT_FAQS: FaqEntry[] = [
  {
    q: '为什么 ChatGPT 网页端（Cloudflare）和 API / Codex（Azure）经常表现不一致？',
    a: 'chatgpt.com 网页端架设在 Cloudflare 边缘节点之后，对机房 ASN、商业 VPN、同 /24 邻居污染以及浏览器自动化特征尤为敏感，极易触发 Cloudflare Turnstile 人机验证；而 api.openai.com 与 Codex CLI 流量大量经由 Azure 基础设施承载。如果本地路由对网页与 API 走了不同出口，就会出现网页顺畅但终端报错（或反之）的割裂现象，可结合上方多域名矩阵与终端出口联动快速定位。',
  },
  {
    q: '为什么反复弹出 Cloudflare Turnstile 人机验证或 403？',
    a: '在出口地区本身合规的前提下，高频触发 Turnstile 或 403 的最常见网络层诱因有三类：命中公开黑名单或商业 VPN 共享出口、高复用公共 VPS 机房段及同 /24 异常邻居密度偏高、以及浏览器存在 webdriver/headless 或 UA 与底层系统不一致等自动化特征。本页的 ChatGPT 综合风控模型已针对这些维度提高权重，方便一眼定位主因。',
  },
  {
    q: 'api.openai.com/compliance/cookie_requirements 接口能说明什么？',
    a: '这是 OpenAI 对外公开的合规探测端点，用于判断访问者所在地区是否需要展示特定 Cookie 告知，同时在部分不受支持地区会直接返回地区受限响应。将其与 chatgpt.com/cdn-cgi/trace 看到的国家交叉验证，比只查静态 IP 归属库更贴近真实访问路径。',
  },
  {
    q: 'ChatGPT 专检页会检测所谓的“降智”吗？',
    a: '不做“降智检测”。模型输出质量波动受提示词、服务端负载、账号等级与上下文长度等多重因素影响，纯网络层检测无法给出可复现的统计结论；本页聚焦在客观可验证的综合环境风控分、多域名出口分流、IP 邻居污染、DNS/WebRTC/IPv6 与浏览器自洽性上。',
  },
  {
    q: '综合环境分很高，是否代表 ChatGPT Plus / Pro 或 API 账号不会触发风控？',
    a: '不能划等号。本页评分严格限定于当前网络与浏览器环境层面，手机 App 端独立风控、账号注册历史、绑卡发卡行地区、账单一致性及异常并发调用行为都会独立影响平台判断，不构成不封号保证。',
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
        aria-label="ChatGPT 综合环境与风控排查指南"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          ChatGPT 综合环境诊断：Cloudflare Turnstile、Web/API 分流与终端一致性
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              区分「地区受限」与「Turnstile / 机房网段风控」
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              排查 ChatGPT 与 Codex 异常时，第一步是分清「地区不支持」与「IP / 环境风控触发」。前者通常是{' '}
              <code className="font-mono-qc">chatgpt.com</code> 边缘识别到的出口国家不在 OpenAI 服务支持范围内；后者则常出现在美、日、新等支持地区，表现为反复弹出 Cloudflare Turnstile、对话中断或 403 拒绝。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              本页在 ChatGPT 专属风控模型中，重点加权了商业 VPN、高频公共 VPS、同 /24 邻居污染、所属 ASN 污染密度与浏览器自动化特征，并把 9 维整体环境核查直接展现在首屏下方，方便逐项对照「当前 vs 建议」。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              网页（Cloudflare）与 API / Codex（Azure）联合自查清单
            </h3>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>核对 3 域名是否落在同一出口</strong>：对比{' '}
                <code className="font-mono-qc">chatgpt.com</code>、
                <code className="font-mono-qc">api.openai.com</code> 与{' '}
                <code className="font-mono-qc">platform.openai.com</code> 的出口地区与耗时落差；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>排查 Codex / 命令行分流</strong>：直接使用本页内嵌的「网页 vs 终端出口联动」核实终端是否落回不同出口，并实时刷新综合风控评分；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>关注 7 日出口稳定性与邻居污染</strong>：避免在多个高污染机房出口间高频切换；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>透明算法可查</strong>：所有 ChatGPT 专属扣分与封顶上限均公开在{' '}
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
            ChatGPT 综合环境检测常见问题
          </h3>
          <FaqAccordion items={CHATGPT_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
