import type { Metadata } from 'next';
import { PageShell } from '@/components/layout/PageShell';

export const metadata: Metadata = {
  title: '使用条款',
  description:
    'IPQC 使用条款与免责声明：检测结果仅代表网络与 IP 层面的客观参考信号，不构成任何第三方平台账号安全或服务可用性担保。',
  alternates: {
    canonical: '/terms',
  },
};

export default function TermsPage() {
  return (
    <PageShell>
      <div className="mx-auto max-w-[780px] py-6">
        {/* Mandatory Draft Review Banner */}
        <div
          className="mb-5 rounded-[10px] border px-4 py-2.5 text-[12.5px] font-medium"
          style={{
            background: 'var(--tone-warn-bg)',
            borderColor: 'color-mix(in srgb, var(--tone-warn) 38%, transparent)',
            color: 'var(--ink-primary)',
          }}
        >
          温馨提示：本页为草稿内容，<strong>上线前由站长最终审阅</strong>。
        </div>

        <h1 className="font-serif-qc m-0 text-[24px] leading-[1.25] font-bold sm:text-[28px]">
          使用条款与免责声明
        </h1>
        <p className="font-mono-qc m-0 mt-1.5 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          草稿日期：2026-12-09 · 适用站点：ipqc.cc
        </p>

        <div className="mt-6 space-y-5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              1. 服务定位：仅限网络诊断参考
            </h2>
            <p className="m-0">
              IPQC（ipqc.cc）面向开发者与普通网络用户提供公网 IP 公开信誉查询、归属地多库对照、浏览器环境一致性检查与终端出口对比等纯诊断工具。本站所有检测结论、纯净度分值与平台网络层标签（「地区可访问 / IP 有风险 / 地区不支持 / 测不到」）均仅反映检测当时的网络与公开数据状态，不代表也不替代任何第三方平台的官方风控结论。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              2. 无担保声明
            </h2>
            <p className="m-0">
              第三方平台（包括但不限于 Anthropic Claude、OpenAI ChatGPT、Google Gemini 及其他在线服务）的账号状态同时受注册资料、支付方式、设备信誉、使用行为及平台实时风控策略影响。本站不对任何账号封禁、身份验证触发、地区策略变动或第三方数据延迟承担责任。请用户始终遵守所在地法律法规及目标平台的服务条款。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              3. 合理使用与防滥用
            </h2>
            <p className="m-0">
              你可以自由使用本页的网页检测、单次 curl 终端检查以及分享生成的质检图片与 Markdown 评测卡。但禁止对本站接口发起高频自动化抓取、拒绝服务攻击、伪造或批量投毒匿名回报数据，本站有权对异常流量实施速率限制。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              4. 第三方数据署名与知识产权
            </h2>
            <p className="m-0">
              本站使用的公开地理定位与威胁情报数据集均遵循其原始开源许可（如 DB-IP Lite CC BY 4.0、PDDL、CC0、MIT、Unlicense）。本站原创界面设计、评分模型文档与文案归站点所有，转载评测结果时请保留来源链接。
            </p>
          </section>
        </div>
      </div>
    </PageShell>
  );
}
