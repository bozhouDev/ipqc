'use client';

import { Check, Copy, Eye, EyeOff, Moon, ShieldCheck, Sun } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { trackEvent } from '@/lib/analytics/client';
import {
  CARD_DIMENSIONS,
  type CardMask,
  type CardSize,
  type CardTheme,
} from '@/lib/card/render-card-svg';

type EmbedFormat = 'html' | 'markdown' | 'bbcode';
type PreviewSurface = 'light' | 'dark';

const ORIGIN = 'https://ipqc.cc';

function buildCardQuery(theme: CardTheme, size: CardSize, mask: CardMask): string {
  const params = new URLSearchParams();
  if (theme !== 'auto') params.set('theme', theme);
  if (size !== 'standard') params.set('size', size);
  if (mask !== '1') params.set('mask', mask);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function buildEmbedSnippet(
  format: EmbedFormat,
  theme: CardTheme,
  size: CardSize,
  mask: CardMask,
): string {
  const qs = buildCardQuery(theme, size, mask);
  const src = `${ORIGIN}/api/card${qs}`;
  const { width, height } = CARD_DIMENSIONS[size];

  if (format === 'html') {
    return [
      `<a href="${ORIGIN}" target="_blank" rel="noopener">`,
      `  <img src="${src}" alt="IPQC 访客 IP 纯净度与网络类型卡片" width="${width}" height="${height}" loading="lazy" />`,
      `</a>`,
    ].join('\n');
  }

  if (format === 'markdown') {
    return `[![IPQC IP 纯净度检测](${src})](${ORIGIN})`;
  }

  return `[url=${ORIGIN}][img]${src}[/img][/url]`;
}

const FORMAT_TABS: ReadonlyArray<{ id: EmbedFormat; label: string; hint: string }> = [
  { id: 'html', label: 'HTML', hint: '个人博客侧边栏 / 独立站' },
  { id: 'markdown', label: 'Markdown', hint: 'GitHub README / 技术社区' },
  { id: 'bbcode', label: 'BBCode', hint: '传统论坛签名档' },
];

export function CardBuilderClient() {
  const { showToast } = useUi();
  const [theme, setTheme] = useState<CardTheme>('auto');
  const [size, setSize] = useState<CardSize>('standard');
  const [mask, setMask] = useState<CardMask>('1');
  const [surface, setSurface] = useState<PreviewSurface>('light');
  const [format, setFormat] = useState<EmbedFormat>('html');
  const [copied, setCopied] = useState(false);

  const query = useMemo(() => buildCardQuery(theme, size, mask), [theme, size, mask]);
  const previewSrc = `/api/card${query}`;
  const dims = CARD_DIMENSIONS[size];
  const snippet = useMemo(
    () => buildEmbedSnippet(format, theme, size, mask),
    [format, theme, size, mask],
  );

  const activeFormatMeta = FORMAT_TABS.find((t) => t.id === format) ?? FORMAT_TABS[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      showToast(`已复制 ${activeFormatMeta.label} 嵌入代码`, 'success');
      trackEvent('card_copy', { format, theme, size, mask });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast('复制失败，请手动选中代码框内容复制', 'warn');
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.12fr_0.88fr]">
      {/* Left: Live SVG Preview + Canvas Switcher */}
      <div className="cert-card-surface flex flex-col justify-between p-5 sm:p-6">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="inline-flex h-2 w-2 rounded-full"
                style={{ background: 'var(--vivid-tier6)' }}
              />
              <span
                className="text-[12.5px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                实时卡片预览（基于当前访客出口渲染）
              </span>
            </div>

            <div
              className="inline-flex items-center rounded-full border p-0.5 text-[11.5px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
              }}
              role="group"
              aria-label="预览画布背景切换"
            >
              <button
                type="button"
                onClick={() => setSurface('light')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 font-medium transition-colors"
                style={{
                  background: surface === 'light' ? 'var(--bg-paper)' : 'transparent',
                  color: surface === 'light' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  boxShadow: surface === 'light' ? 'var(--shadow-card)' : 'none',
                }}
              >
                <Sun className="h-3 w-3" />
                <span>浅色画布</span>
              </button>
              <button
                type="button"
                onClick={() => setSurface('dark')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 font-medium transition-colors"
                style={{
                  background: surface === 'dark' ? '#181C22' : 'transparent',
                  color: surface === 'dark' ? '#F3F4F6' : 'var(--ink-muted)',
                }}
              >
                <Moon className="h-3 w-3" />
                <span>深色画布</span>
              </button>
            </div>
          </div>

          {/* Preview Canvas */}
          <div
            data-replay-block=""
            className="mt-4 flex min-h-[176px] items-center justify-center rounded-xl border p-4 transition-colors duration-200 sm:p-6"
            style={{
              backgroundColor: surface === 'dark' ? '#0B0D11' : '#F3F5F8',
              borderColor:
                surface === 'dark' ? 'rgba(255,255,255,0.09)' : 'var(--border-default)',
              backgroundImage:
                surface === 'dark'
                  ? 'radial-gradient(rgba(255,255,255,0.06) 1px, transparent 1px)'
                  : 'radial-gradient(rgba(15,23,42,0.06) 1px, transparent 1px)',
              backgroundSize: '16px 16px',
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewSrc}
              alt="IPQC 访客 IP 纯净度与网络类型卡片实时预览"
              width={dims.width}
              height={dims.height}
              className="block h-auto max-w-full rounded-[14px]"
              style={{
                boxShadow:
                  surface === 'dark'
                    ? '0 14px 34px -14px rgba(0,0,0,0.85)'
                    : '0 10px 26px -12px rgba(15,23,42,0.16)',
              }}
            />
          </div>

          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <span className="font-mono-qc break-all">
              接口地址：{`${ORIGIN}${previewSrc}`}
            </span>
            <span className="font-mono-qc shrink-0">
              {dims.width} × {dims.height} SVG
            </span>
          </div>
        </div>

        {/* Code Copy Area */}
        <div
          className="mt-5 border-t pt-4"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="inline-flex items-center gap-1 rounded-lg border p-0.5"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
              }}
              role="tablist"
              aria-label="嵌入代码格式"
            >
              {FORMAT_TABS.map((tab) => {
                const active = format === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFormat(tab.id)}
                    className="cursor-pointer rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors"
                    style={{
                      background: active ? 'var(--bg-paper)' : 'transparent',
                      color: active ? 'var(--ink-primary)' : 'var(--ink-muted)',
                      boxShadow: active ? 'var(--shadow-card)' : 'none',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-all active:scale-[0.98]"
              style={{
                background: copied ? 'var(--tone-ok)' : 'var(--bg-inverse)',
                color: copied ? '#FFFFFF' : 'var(--ink-inverse)',
              }}
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? '已复制' : `复制 ${activeFormatMeta.label}`}</span>
            </button>
          </div>

          <p className="m-0 mt-2 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            适用场景：{activeFormatMeta.hint} · 外层链接规范指向{' '}
            <code className="font-mono-qc">https://ipqc.cc</code>
          </p>

          <pre
            className="mt-2 overflow-x-auto rounded-xl border p-3.5 text-[12px] leading-[1.65]"
            style={{
              background: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--ink-primary)',
            }}
          >
            <code>{snippet}</code>
          </pre>
        </div>
      </div>

      {/* Right: Parameter Configurator */}
      <div className="panel-surface flex flex-col justify-between gap-5 p-5 sm:p-6">
        <div className="space-y-5">
          <div>
            <h2 className="font-serif-qc m-0 text-[16px] font-bold">自定义卡片参数</h2>
            <p className="m-0 mt-1 text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
              全封闭 3 项参数白名单；仅当参数不同于默认值时才会拼接到 URL 中，保持嵌入代码极简清爽。
            </p>
          </div>

          {/* Theme selector */}
          <div>
            <div
              className="mb-2 text-[12.5px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              1. 主题模式（<code className="font-mono-qc">theme</code>）
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'auto', title: '自动适配', desc: '跟随访客系统' },
                  { id: 'light', title: '浅色卡片', desc: '固定白底' },
                  { id: 'dark', title: '深色卡片', desc: '固定石墨底' },
                ] as const
              ).map((item) => {
                const active = theme === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTheme(item.id)}
                    aria-pressed={active}
                    className="cursor-pointer rounded-xl border p-2.5 text-left transition-all"
                    style={{
                      borderColor: active ? 'var(--ink-primary)' : 'var(--border-default)',
                      background: active ? 'var(--bg-elevated)' : 'var(--bg-paper)',
                    }}
                  >
                    <div
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {item.title}
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {item.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Size selector */}
          <div>
            <div
              className="mb-2 text-[12.5px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              2. 卡片尺寸（<code className="font-mono-qc">size</code>）
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  {
                    id: 'standard',
                    title: '标准信息卡',
                    desc: '420 × 120 · 含 ASN 与完整标签',
                  },
                  {
                    id: 'compact',
                    title: '紧凑徽章条',
                    desc: '320 × 72 · 适合论坛签名与 README',
                  },
                ] as const
              ).map((item) => {
                const active = size === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSize(item.id)}
                    aria-pressed={active}
                    className="cursor-pointer rounded-xl border p-2.5 text-left transition-all"
                    style={{
                      borderColor: active ? 'var(--ink-primary)' : 'var(--border-default)',
                      background: active ? 'var(--bg-elevated)' : 'var(--bg-paper)',
                    }}
                  >
                    <div
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {item.title}
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {item.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Privacy Mask toggle */}
          <div>
            <div
              className="mb-2 text-[12.5px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              3. IP 隐私脱敏（<code className="font-mono-qc">mask</code>）
            </div>
            <label
              className="flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors"
              style={{
                borderColor: mask === '0' ? 'var(--tone-warn)' : 'var(--border-default)',
                background: mask === '0' ? 'var(--tone-warn-bg)' : 'var(--bg-elevated)',
              }}
            >
              <input
                type="checkbox"
                checked={mask === '0'}
                onChange={(e) => setMask(e.target.checked ? '0' : '1')}
                className="mt-0.5 h-4 w-4 shrink-0 accent-current"
              />
              <div className="min-w-0">
                <div
                  className="flex items-center gap-1.5 text-[12.5px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {mask === '0' ? (
                    <Eye className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <EyeOff className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>显示完整 IP（mask=0）</span>
                </div>
                <p
                  className="m-0 mt-1 text-[11.5px] leading-[1.6]"
                  style={{
                    color: mask === '0' ? 'var(--tone-warn)' : 'var(--ink-secondary)',
                  }}
                >
                  {mask === '0'
                    ? '仅建议用于本人自测页；公开博客与论坛签名强烈建议保持默认脱敏。'
                    : '当前保持默认脱敏（IPv4 显示前两段如 203.0.x.x，IPv6 仅显示前两组如 2606:4700::xxxx），防截图泄密。'}
                </p>
              </div>
            </label>
          </div>
        </div>

        {/* Security & Zero-storage assurance footer */}
        <div
          className="rounded-xl border p-3.5 text-[12px] leading-[1.65]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-secondary)',
          }}
        >
          <div
            className="mb-1 flex items-center gap-1.5 font-semibold"
            style={{ color: 'var(--tone-ok)' }}
          >
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>无状态 · 零存储 · 防串号承诺</span>
          </div>
          <p className="m-0">
            卡片接口仅在内存离线索引中即时计算当前访问者出口，不写数据库、不落盘缓存、不种
            Cookie、不支持 <code className="font-mono-qc">?ip=</code> 批量查询，并强制发送{' '}
            <code className="font-mono-qc">CDN-Cache-Control: no-store</code> 防止中间代理串号。
          </p>
        </div>
      </div>
    </div>
  );
}
