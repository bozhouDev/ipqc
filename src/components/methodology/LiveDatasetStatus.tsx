'use client';

import { Database, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { VersionInfo } from '@/types/ipqc';

export function LiveDatasetStatus() {
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/version', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: VersionInfo | null) => {
        if (data) setInfo(data);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="panel-surface p-4">
        <div className="skeleton-shimmer h-5 w-48 rounded" />
        <div className="skeleton-shimmer mt-3 h-16 rounded" />
      </div>
    );
  }

  if (!info) return null;

  const sourceEntries = Object.entries(info.datasets.sources || {});

  return (
    <div className="panel-surface overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{
          borderColor: 'var(--border-default)',
          background: 'var(--bg-elevated)',
        }}
      >
        <div>
          <div className="flex items-center gap-2 text-[13.5px] font-bold">
            <Database className="h-4 w-4" style={{ color: 'var(--tone-ok)' }} />
            <span>当前线上离线引擎实时快照</span>
          </div>
          <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            仅展示公开离线数据集与自有库公开派生索引，不含商业在线接口短期缓存与用户查询记录
          </p>
        </div>
        <div className="font-mono-qc flex items-center gap-3 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          <span>版本 v{info.version} ({(info.commit || 'unknown').slice(0, 7)})</span>
          {info.datasets.builtAt ? (
            <span className="inline-flex items-center gap-1">
              <RefreshCw className="h-3 w-3" />
              <span>数据构建：{new Date(info.datasets.builtAt).toLocaleString('zh-CN')}</span>
            </span>
          ) : null}
        </div>
      </div>

      {sourceEntries.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2 lg:grid-cols-3">
          {sourceEntries.map(([key, meta]) => (
            <div
              key={key}
              className="rounded-[10px] border px-3 py-2"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-qc text-[12px] font-bold">{key}</span>
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                  style={{ background: 'var(--bg-paper)', color: 'var(--ink-muted)' }}
                >
                  {meta.license}
                </span>
              </div>
              <div
                className="font-mono-qc mt-1 text-[13px] font-semibold"
                style={{ color: 'var(--tone-ok)' }}
              >
                {meta.records.toLocaleString('zh-CN')} 条记录
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="p-4 text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
          离线索引加载状态：{info.datasets.loaded ? '已就绪' : '初始化中'}
        </div>
      )}
    </div>
  );
}
