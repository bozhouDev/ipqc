import type { IpReport } from '@/types/ipqc';

/**
 * 统一正式黑名单命中事实（首页主卡、专项页与推广层共同复用）。
 *
 * 严格以评分引擎经豁免（住宅单源邮件列表、移动/CGNAT、策略提示、Anycast 等）
 * 处理后产出的 `flags.blacklistHitCount > 0` 为唯一判据，杜绝首页主卡显示
 * 「黑名单 0 命中」而推广条宣称「命中黑名单」的口径穿帮。
 */
export function getConfirmedBlacklistHitCount(report: IpReport | null | undefined): number {
  const hits = report?.flags?.blacklistHitCount;
  return typeof hits === 'number' && Number.isFinite(hits) && hits > 0 ? Math.trunc(hits) : 0;
}

export function hasConfirmedBlacklistHit(report: IpReport | null | undefined): boolean {
  return getConfirmedBlacklistHitCount(report) > 0;
}
