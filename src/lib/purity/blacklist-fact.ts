import type { IpReport } from '@/types/ipqc';

/**
 * 统一正式黑名单命中事实（首页主卡、任务条、档案页、EN 视图、环境建议与推广层共同复用）。
 *
 * 严格区分「真实公开黑名单命中（实时 DNSBL / IPsum / Bitwire / Spamhaus DROP /
 * ASN-DROP / Avastel Bot / 离线 Blocklist.de）」与「仅外部风控源标记滥用
 * （isAbuser=true 但实时与离线黑名单均 0 命中）」，杜绝 `engine.ts` 为纯外部滥用
 * 写入 `blacklistHitCount=1`（`命中 外部滥用情报`）导致跨模块口径穿帮。
 */
export function hasDirectBlacklistSource(report: IpReport | null | undefined): boolean {
  if (!report) return false;
  const f = report.flags;
  if (
    (f.effectiveDnsblHits?.length ?? 0) > 0 ||
    f.ipsumHits >= 1 ||
    f.inBitwire ||
    f.inSpamhausDrop ||
    f.inAsnDrop ||
    f.isBotProxy
  ) {
    return true;
  }
  if (
    report.score.breakdown.some((b) => b.id === 'blocklist_de') ||
    Boolean(f.blacklistSummary?.includes('Blocklist.de'))
  ) {
    return true;
  }
  return false;
}

/** 仅外部风控源标记了滥用风险，但实时 DNSBL 与离线黑名单均 0 命中 */
export function isExternalAbuseOnly(report: IpReport | null | undefined): boolean {
  if (!report) return false;
  if (hasDirectBlacklistSource(report)) return false;
  const f = report.flags;
  const summaryOnlyExternal =
    typeof f.blacklistSummary === 'string' &&
    f.blacklistSummary.trim() === '命中 外部滥用情报';
  const hasExternalBreakdown = report.score.breakdown.some((b) => b.id === 'external_abuser');
  if (summaryOnlyExternal || hasExternalBreakdown) return true;
  if (f.isAbuser && !f.isTor && (f.blacklistHitCount ?? 0) === 0) return true;
  return false;
}

/** 真实公开黑名单命中计数（剔除仅「外部滥用情报」占位项） */
export function getDirectBlacklistHitCount(report: IpReport | null | undefined): number {
  if (!report || isExternalAbuseOnly(report)) return 0;
  const hits = report.flags?.blacklistHitCount;
  if (typeof hits === 'number' && Number.isFinite(hits) && hits > 0) {
    return Math.trunc(hits);
  }
  return hasDirectBlacklistSource(report) ? 1 : 0;
}

/** 是否存在真实公开黑名单命中（剔除纯外部滥用标记） */
export function hasDirectBlacklistHit(report: IpReport | null | undefined): boolean {
  return getDirectBlacklistHitCount(report) > 0;
}

/** 向后兼容别名：统一指向真实公开黑名单口径 */
export function getConfirmedBlacklistHitCount(report: IpReport | null | undefined): number {
  return getDirectBlacklistHitCount(report);
}

export function hasConfirmedBlacklistHit(report: IpReport | null | undefined): boolean {
  return hasDirectBlacklistHit(report);
}
