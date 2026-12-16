'use client';

import { ChevronDown, Eye } from 'lucide-react';
import { useState } from 'react';
import type {
  BrowserSignalProbeState,
  ChineseBrowserSignalItem,
} from '@/types/ipqc';

export const CHINESE_SIGNALS_NEUTRAL_NOTE =
  '这些是网页通过标准浏览器接口推测出的本机信息，本页不计分。';

const STATE_BADGE_META: Record<
  BrowserSignalProbeState,
  { label: string; bg: string; color: string; dot: string }
> = {
  unavailable: {
    label: '接口未读到',
    bg: 'var(--tone-neutral-bg)',
    color: 'var(--tone-neutral)',
    dot: 'var(--vivid-tier0)',
  },
  not_matched: {
    label: '未发现匹配',
    bg: 'var(--bg-subtle)',
    color: 'var(--ink-secondary)',
    dot: 'var(--vivid-tier0)',
  },
  matched: {
    label: '已读到信号',
    bg: 'var(--tone-tier4-bg)',
    color: 'var(--tone-tier4)',
    dot: 'var(--vivid-tier4)',
  },
};

export interface ChineseEnvSignalsCardProps {
  signals: ChineseBrowserSignalItem[] | null | undefined;
  isLoading?: boolean;
  /** 默认折叠（方案 C）；仅在测试中可传 true 检验展开态 */
  defaultOpen?: boolean;
}

/**
 * 方案 C：在 3×3 环境体检矩阵下方独立放置默认折叠的本机可读信号区块（三家 AI 页共用）。
 * 严守 K1 / K2 / K6：不计分、不出总分或分档、不给修改建议、文案不出现特定平台名。
 */
export function ChineseEnvSignalsCard({
  signals,
  isLoading = false,
  defaultOpen = false,
}: ChineseEnvSignalsCardProps) {
  const [open, setOpen] = useState<boolean>(defaultOpen);
  const items = signals && signals.length > 0 ? signals : null;

  return (
    <section
      data-nosnippet
      data-replay-block=""
      data-browser-signals-card="true"
      aria-label="网页能读到的本机信号"
      className="mt-4 overflow-hidden rounded-2xl border"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        >
          <Eye
            className="h-4 w-4 shrink-0"
            style={{ color: 'var(--ink-secondary)' }}
            aria-hidden="true"
          />
          <span
            className="text-[14.5px] font-bold"
            style={{ color: 'var(--ink-primary)' }}
          >
            网页能读到的本机信号
          </span>
          <span
            className="hidden rounded-full px-2 py-[1px] text-[11.5px] font-medium sm:inline-block"
            style={{
              background: 'var(--bg-subtle)',
              color: 'var(--ink-muted)',
            }}
          >
            {isLoading && !items ? '检测中…' : '4 项浏览器接口读数 · 不计分'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[13px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          <span>{open ? '收起' : '展开'}</span>
          <ChevronDown
            className={`h-4 w-4 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {open ? (
        <div
          className="space-y-3 border-t p-4 sm:p-5"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
          }}
        >
          <p
            className="m-0 text-[12.5px] leading-[1.6]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {CHINESE_SIGNALS_NEUTRAL_NOTE}
          </p>

          {items ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {items.map((item) => {
                const badge = STATE_BADGE_META[item.state];
                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-2 rounded-xl border p-3.5"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-elevated)',
                    }}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-[13.5px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {item.label}
                        </span>
                        <span
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-[2px] text-[11px] font-semibold whitespace-nowrap"
                          style={{ background: badge.bg, color: badge.color }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: badge.dot }}
                          />
                          <span>{badge.label}</span>
                        </span>
                      </div>

                      <div
                        className="mt-1.5 text-[13px] font-medium leading-[1.55]"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {item.summary}
                      </div>

                      <p
                        className="m-0 mt-1 text-[12px] leading-[1.6]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {item.detail}
                      </p>
                    </div>

                    <div
                      className="font-mono-qc border-t pt-1.5 text-[11px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-muted)',
                      }}
                    >
                      探测方式：{item.method}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              className="rounded-xl border px-3.5 py-3 text-[12.5px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-muted)',
              }}
            >
              {isLoading
                ? '正在通过浏览器本地接口读取字体、语音、货币格式与国旗 Emoji 信号…'
                : '暂未获取到浏览器本地信号读数。'}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
