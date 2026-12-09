import type { Metadata } from 'next';
import { PageShell } from '@/components/layout/PageShell';

export const metadata: Metadata = {
  title: '隐私政策',
  description:
    'IPQC 隐私政策说明：浏览器端环境检测仅在本地计算不上传，服务端仅做公开 IP 查询短期缓存与最小化安全日志。',
  alternates: {
    canonical: '/privacy',
  },
};

export default function PrivacyPage() {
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
          隐私政策
        </h1>
        <p className="font-mono-qc m-0 mt-1.5 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          草稿日期：2026-12-09 · 适用站点：ipqc.cc
        </p>

        <div className="mt-6 space-y-5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              1. 浏览器端环境检测：100% 本地计算，绝不上传
            </h2>
            <p className="m-0">
              你在本站触发的 WebRTC 候选地址探测、系统时区、首选语言、Intl 区域格式、中文字体检测、语音包列表、DNS 解析回显以及本地历史对比记录，全部仅在你的浏览器内存中实时运算，历史对比记录仅存储在浏览器本地{' '}
              <code className="font-mono-qc">localStorage</code> 中（你可随时一键清空）。本站服务器不会收集、上传或关联你的设备指纹档案。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              2. 服务端处理与分层缓存
            </h2>
            <ul className="m-0 list-disc space-y-1.5 pl-5">
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>公网 IP 查询缓存</strong>：为加快查询速度并减少对上游公开源的重复请求，服务端会按网段（IPv4 /24、IPv6 /48）缓存归属地与 ASN 静态属性，按单 IP 短期缓存（24–72 小时）风险核验结果，不将其与任何个人身份或浏览器会话绑定。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>网页 vs 终端联动令牌</strong>：你主动生成联动命令时，临时令牌与对应两端出口 IP 仅短暂保留 2 分钟，过期后自动失效清理。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>主动匿名回报</strong>：仅当你主动点击页面底部的「一直正常 / 遇到验证或被封」按钮时，服务端才会记录你当前会话测得的公网 IP、所选分类与提交时间，用于改进评分模型，不记录任何个人身份信息。
              </li>
            </ul>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              3. 第三方探测端点说明
            </h2>
            <p className="m-0">
              为了如实测出不同目标站看到的出口 IP 与接口状态，你的浏览器会直接向部分公开第三方域名发起只读探测请求（例如{' '}
              <code className="font-mono-qc">api4.ipify.org</code>、<code className="font-mono-qc">claude.ai/cdn-cgi/trace</code>、<code className="font-mono-qc">chatgpt.com/cdn-cgi/trace</code>、<code className="font-mono-qc">api.anthropic.com</code>、<code className="font-mono-qc">api.openai.com</code>、公共 STUN 服务器及公共 DNS 解析器回显接口）。这些请求直接由你的浏览器发出，受相应第三方服务自身的隐私政策约束。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              4. 匿名访问统计与无追踪广告
            </h2>
            <p className="m-0">
              本站不接入第三方广告网络，不放置跨站追踪像素，也不向第三方出售或共享用户数据。如站点启用自建无 Cookie 统计（Umami），仅用于了解页面访问趋势与功能使用率。
            </p>
          </section>
        </div>
      </div>
    </PageShell>
  );
}
