import type { Metadata } from 'next';
import Link from 'next/link';
import { GeminiWorkbench } from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput } from '@/components/ui/theme-tokens';

interface GeminiPageProps {
  searchParams: Promise<{ ip?: string | string[] }>;
}

export async function generateMetadata({
  searchParams,
}: GeminiPageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const extracted = rawIp ? extractIpFromUserInput(rawIp)?.ip : null;

  if (extracted || (rawIp && rawIp.trim())) {
    return {
      title: `Gemini IP 专检 · ${extracted || rawIp!.trim()}`,
      description: `查看 ${extracted || rawIp!.trim()} 在 Google Gemini App / API 网络层面的地区与纯净度诊断结果。`,
      robots: { index: false, follow: true },
      alternates: { canonical: '/gemini' },
    };
  }

  return {
    title: 'Gemini IP 与出口地区检测',
    description:
      '检测当前出口访问 Google Gemini App 与 Gemini API 的网络层状态：核对双轨支持地区名单、多地理库定位一致性，并解释 Google 账号归属地优先于实时 IP 的核心机制。',
    alternates: { canonical: '/gemini' },
  };
}

const GEMINI_FAQS: FaqEntry[] = [
  {
    q: '为什么 IP 显示在美国且纯净度 90+，打开 Gemini 仍提示所在地区不支持？',
    a: '因为 Google 对 Gemini 网页端与 App 端的地区判定不仅看当前连接 IP，还会参考你的 Google 账号关联国家、Google Play 商店归属地以及历史付款资料所在国。如果账号归属地长期锁定在不受支持地区，单纯更换纯净 IP 也可能依然被拒。',
  },
  {
    q: 'Gemini 网页/App 与 Gemini API（AI Studio）的支持地区完全一样吗？',
    a: '并不完全相同。Google 分别维护面向消费级网页/App 的地区名单与面向开发者 Gemini API / AI Studio 的可用地区与计费层名单，部分欧洲地区或特定区域在免费 API 配额与网页功能上线节奏上存在差异，因此需要分开对照。',
  },
  {
    q: '浏览器探测 generativelanguage.googleapis.com 返回 400 是正常的吗？',
    a: '是的。我们故意使用一个公开无效占位参数向接口发起只读请求，若在支持网络区域内到达 Google 鉴权层，服务会返回标准的 HTTP 400（API_KEY_INVALID）。但必须诚实说明：该信号仅作网络层可达性辅助参考，不能替代官方地区名单与账号归属地核验。',
  },
  {
    q: '为什么不同 IP 地理库对同一个 IP 的国家定位不一样，这会影响 Gemini 吗？',
    a: '会。Google 内部维护自有地理定位库，对跨区广播 IP（登记国与实际使用国不同）的纠偏速度往往与第三方数据库不同步。如果你的 IP 在上方「多库归属地」中出现国家分歧，或被标记为「广播 IP」，在 Google 侧看到的地区就有可能和普通工具显示的国家不一致。',
  },
  {
    q: 'IPv6 会导致 Gemini 地区判定漂移吗？',
    a: '有可能。Google 全面优先支持 IPv6 连接；如果当前网络同时存在 IPv4 与 IPv6，而 IPv6 出口被识别到不同国家或直连回不受支持地区，就可能出现“明明查 IPv4 在美国，打开 Google 服务却提示地区受限”的错位现象。',
  },
];

export default async function GeminiPage({ searchParams }: GeminiPageProps) {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const lookupIp = rawIp ? (extractIpFromUserInput(rawIp)?.ip ?? null) : null;

  return (
    <PageShell>
      <GeminiWorkbench initialLookupIp={lookupIp} />

      {/* Differentiated SSR Diagnostic Guide for Gemini */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        aria-label="Gemini IP 与出口排查指南"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          Gemini 出口诊断指南：双轨地区名单、广播段与账号归属地
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么 Gemini 排查最容易踩「广播 IP + IPv6」的坑？
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              相较于其他平台，Google 生态在网络层有两个鲜明特点：一是 Google 对{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>IPv6 的连接优先级极高</strong>
              ，一旦双栈环境下 IPv4 与 IPv6 出口归属不一致，Google 服务往往会直接读取 IPv6 对应的归属地；二是 Google 自有 IP 地理数据库对广播段的收敛较严格，不少登记在亚太或其他受限区、仅靠第三方库标注为美/日的广播段，在 Google 侧仍会被识别回原登记国。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              因此，在评估 Gemini 出口健康度时，除纯净度分值外，建议重点核对上方明细中的<strong>「原生 / 广播研判」</strong>、<strong>「多库归属地一致性」</strong>与<strong>「IPv6 双栈出口」</strong>三项指标。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              区分「网络层可访问」与「账号层资格」
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              即使当前页面显示「地区可访问」，也请记住它严格只代表网络和 IP 层面。实际使用 Gemini 网页版、移动端或开发者 API 时，还受以下非 IP 因素影响：
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>Google 账号关联地区与年龄认证状态（Workspace 账号还受管理员开关限制）；</li>
              <li>Gemini App 与 Gemini API 分别对应不同的官方支持名单与计费要求；</li>
              <li>命令行或本地脚本调用 Gemini API 时，请前往{' '}
                <Link href="/cli" className="font-semibold underline underline-offset-3">
                  网页 vs 终端出口联动
                </Link>{' '}
                确认终端出口没有落回不受支持地区。
              </li>
            </ul>
          </article>
        </div>

        <div className="mt-6">
          <h3 className="font-serif-qc m-0 mb-3 text-[16px] font-bold">
            Gemini IP 检测常见问题
          </h3>
          <FaqAccordion items={GEMINI_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
