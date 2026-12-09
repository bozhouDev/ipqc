import {
  AI_REGION_SNAPSHOT_DATE,
  GEMINI_API_UNSUPPORTED_COUNTRIES,
  GEMINI_APP_UNSUPPORTED_COUNTRIES,
} from '@/lib/probes/ai-platforms';
import { countryCodeToZh } from '@/lib/probes/utils';
import { AI_RISK_PLATFORM_WEIGHTS } from '@/lib/scoring/ai-risk-rules';

const BOTH_DISPLAY_ORDER = [
  'CN',
  'HK',
  'MO',
  'RU',
  'BY',
  'IR',
  'KP',
  'SY',
  'CU',
  'AF',
  'VE',
  'SD',
  'SS',
] as const;

const API_ONLY_DISPLAY_ORDER = ['SO', 'CF', 'CD', 'ER', 'LY', 'YE'] as const;

function sortCountryCodes(codes: string[], preferredOrder: readonly string[]): string[] {
  const rank = new Map<string, number>(preferredOrder.map((code, idx) => [code, idx]));
  return [...codes].sort((a, b) => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a.localeCompare(b);
  });
}

function formatCountryBadge(code: string): string {
  const zh = countryCodeToZh(code);
  return zh === code ? code : `${zh} (${code})`;
}

export function GeminiDualTrackTable() {
  const bothCodes = sortCountryCodes(
    [...GEMINI_APP_UNSUPPORTED_COUNTRIES].filter((code) =>
      GEMINI_API_UNSUPPORTED_COUNTRIES.has(code),
    ),
    BOTH_DISPLAY_ORDER,
  );
  const apiOnlyCodes = sortCountryCodes(
    [...GEMINI_API_UNSUPPORTED_COUNTRIES].filter(
      (code) => !GEMINI_APP_UNSUPPORTED_COUNTRIES.has(code),
    ),
    API_ONLY_DISPLAY_ORDER,
  );

  const w = AI_RISK_PLATFORM_WEIGHTS.gemini;
  const singleTrack = w.regionSingleTrackUnsupported;

  const weightRows = [
    {
      dimension: '双轨 / 单轨地区受限',
      weight: `双轨 ${w.regionUnsupported.delta} · 单轨 ${singleTrack?.delta ?? -24}`,
      cap: `双轨 ≤ ${w.regionUnsupported.cap ?? 12} · 单轨 ≤ ${singleTrack?.cap ?? 55}`,
      reason:
        'Google 将消费级 Gemini 网页 / App 与开发者 Gemini API（AI Studio）分成两份地区名单，双轨同受限直接触发最低档封顶，仅单轨受限则按局部可达降权。',
    },
    {
      dimension: 'IPv6 跨国分流 / 活跃双栈',
      weight: `跨区 ${w.ipv6CrossCountry.delta} · 双栈 ${w.ipv6ActiveDualStack.delta}`,
      cap: `跨区 ≤ ${w.ipv6CrossCountry.cap ?? 48} · 双栈 ≤ ${w.ipv6ActiveDualStack.cap ?? 68}`,
      reason:
        'Google 全系服务高度优先经由 IPv6 建立连接；双栈环境下若 IPv6 出口落在受限区或与 IPv4 不在同一国家，访问判定往往以 IPv6 为准，因此加权显著高于通用模型。',
    },
    {
      dimension: '跨区广播 IP（RIR 登记国 ≠ 定位国）',
      weight: `${w.broadcastIp.delta}`,
      cap: w.broadcastIp.cap !== undefined ? `≤ ${w.broadcastIp.cap}` : '无硬上限',
      reason:
        'Google 自有 GeoIP 库对五大 RIR 跨区广播段与租赁网段的收敛更新普遍滞后于第三方商业库，容易被按原登记国拦截。',
    },
    {
      dimension: '多地理库国家分歧',
      weight: `${w.geoCountryDiscrepancy.delta}`,
      cap:
        w.geoCountryDiscrepancy.cap !== undefined
          ? `≤ ${w.geoCountryDiscrepancy.cap}`
          : '无硬上限',
      reason:
        '当 DB-IP 等多源地理库对同一出口的国家归属给出冲突结论时，Google 侧更容易回退历史归属地，导致地区校验抖动。',
    },
  ];

  return (
    <div className="mt-4 space-y-4">
      {/* 表 1：双轨地区差异对照（单一真源） */}
      <div
        className="panel-surface overflow-hidden"
        data-gemini-dual-track="true"
      >
        <div
          className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-3 sm:px-5"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
        >
          <h3 className="font-serif-qc m-0 text-[15.5px] font-bold">
            Gemini 网页 / App 与 Gemini API（AI Studio）双轨受限地区差异对照
          </h3>
          <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            参考快照：{AI_REGION_SNAPSHOT_DATE} · 已知受限排除表取反参考，不构成官方承诺
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr
                className="border-b text-left text-[11.5px]"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)',
                }}
              >
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">双轨分类</th>
                <th className="px-4 py-2.5 font-semibold">覆盖地区名单（与引擎单一真源同步）</th>
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">规则扣分与硬上限</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                <td className="px-4 py-3 align-top font-semibold whitespace-nowrap">
                  <div>双轨共同受限地区</div>
                  <div
                    className="font-mono-qc mt-0.5 text-[11px] font-normal"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    App + API 共 {bothCodes.length} 个
                  </div>
                </td>
                <td className="px-4 py-3 align-top" style={{ color: 'var(--ink-secondary)' }}>
                  <div className="flex flex-wrap gap-1.5">
                    {bothCodes.map((code) => (
                      <span
                        key={code}
                        className="font-mono-qc inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px]"
                        style={{
                          borderColor: 'var(--border-default)',
                          background: 'var(--bg-elevated)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        {formatCountryBadge(code)}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="font-mono-qc px-4 py-3 align-top whitespace-nowrap">
                  <div className="font-bold" style={{ color: 'var(--tone-bad)' }}>
                    {w.regionUnsupported.delta} 分
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--tone-warn)' }}>
                    硬上限 ≤ {w.regionUnsupported.cap ?? 12}
                  </div>
                </td>
              </tr>

              <tr className="border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                <td className="px-4 py-3 align-top font-semibold whitespace-nowrap">
                  <div>仅 Gemini API 额外受限地区</div>
                  <div
                    className="font-mono-qc mt-0.5 text-[11px] font-normal"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    API − App 差集 {apiOnlyCodes.length} 个
                  </div>
                </td>
                <td className="px-4 py-3 align-top" style={{ color: 'var(--ink-secondary)' }}>
                  <div className="flex flex-wrap gap-1.5">
                    {apiOnlyCodes.map((code) => (
                      <span
                        key={code}
                        className="font-mono-qc inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px]"
                        style={{
                          borderColor: 'var(--border-default)',
                          background: 'var(--bg-elevated)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        {formatCountryBadge(code)}
                      </span>
                    ))}
                  </div>
                  <p className="m-0 mt-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    上述 {apiOnlyCodes.length} 个地区位于 Gemini API（AI Studio）已知受限排除表内，调用开发者接口时更容易被按地区拒绝。
                  </p>
                </td>
                <td className="font-mono-qc px-4 py-3 align-top whitespace-nowrap">
                  <div className="font-bold" style={{ color: 'var(--tone-warn)' }}>
                    {singleTrack?.delta ?? -24} 分
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--tone-warn)' }}>
                    硬上限 ≤ {singleTrack?.cap ?? 55}
                  </div>
                </td>
              </tr>

              <tr className="border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                <td className="px-4 py-3 align-top font-semibold whitespace-nowrap">
                  不在已知受限名单内的地区
                </td>
                <td className="px-4 py-3 align-top" style={{ color: 'var(--ink-secondary)' }}>
                  仅说明出口国家未落在上方已知受限排除表内；实际仍需结合{' '}
                  <code className="font-mono-qc">generativelanguage.googleapis.com</code>{' '}
                  只读接口响应（预期返回 <code className="font-mono-qc">HTTP 400 API_KEY_INVALID</code>
                  ）、IPv6 出口归属地以及网页不可见的 Google 账号关联地区综合核对。
                </td>
                <td
                  className="font-mono-qc px-4 py-3 align-top whitespace-nowrap"
                  style={{ color: 'var(--tone-ok)' }}
                >
                  <div>0 扣分</div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    继续核查其余 8 维
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 表 2：Gemini 专属加权规则对照（单一真源） */}
      <div className="panel-surface overflow-hidden">
        <div
          className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-3 sm:px-5"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
        >
          <h3 className="font-serif-qc m-0 text-[15.5px] font-bold">
            为什么 Gemini 专检对 IPv6、跨区广播与多库分歧加权更重（单一真源规则对照）
          </h3>
          <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            直接读取评分引擎规则常量
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr
                className="border-b text-left text-[11.5px]"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)',
                }}
              >
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">关键网络信号</th>
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">扣分权重</th>
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">硬上限</th>
                <th className="px-4 py-2.5 font-semibold">Google 生态网络特征说明</th>
              </tr>
            </thead>
            <tbody>
              {weightRows.map((row) => (
                <tr
                  key={row.dimension}
                  className="border-t"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <td className="px-4 py-2.5 align-top font-semibold whitespace-nowrap">
                    {row.dimension}
                  </td>
                  <td
                    className="font-mono-qc px-4 py-2.5 align-top font-bold whitespace-nowrap"
                    style={{ color: 'var(--tone-bad)' }}
                  >
                    {row.weight}
                  </td>
                  <td
                    className="font-mono-qc px-4 py-2.5 align-top font-semibold whitespace-nowrap"
                    style={{ color: 'var(--tone-warn)' }}
                  >
                    {row.cap}
                  </td>
                  <td className="px-4 py-2.5 align-top" style={{ color: 'var(--ink-secondary)' }}>
                    {row.reason}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
