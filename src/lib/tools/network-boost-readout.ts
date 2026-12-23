import { retestBasis } from './network-boost-retest';
import type { BoostReport, BoostRetestComparison } from './network-boost-types';

interface ScoreReadout {
  title: string;
  detail: string;
  headline?: string;
  summary?: string;
}

function dnsTime(report: BoostReport) {
  const { dnsExactTiming, dnsMs } = report.metrics;
  return dnsExactTiming && dnsMs !== null && dnsMs > 0 ? dnsMs : null;
}

export function comparisonBasis(retest: BoostRetestComparison) {
  return retest.basis ?? retestBasis(retest.before, retest.after, retest.change ?? 'unknown');
}

/** 只用本次观测值解释分数，不从图表文案或参考线反推实测耗时。 */
export function getScoreReadout(report: BoostReport, retest: BoostRetestComparison | null): ScoreReadout {
  const { metrics: m, totalScore, measuredCount, primaryKey, bottleneck } = report;
  const measured = report.dimensions.filter((d) => d.measured);
  const count = `已测 ${measuredCount} 项`;
  const dns = dnsTime(report);
  const start = m.ttfbMs;
  const ping = m.pingMedianMs;
  if (totalScore === null || !measuredCount) {
    return { title: '暂未评分', detail: measuredCount ? count : '缺少有效读数' };
  }
  if (retest) {
    const { before, outcome } = retest;
    const basis = comparisonBasis(retest);
    if (basis !== 'same' || before.totalScore === null) {
      return { title: '仅看本次结果', detail: basis === 'different' ? '两次测试条件不同' : '部分数据缺失' };
    }
    const delta = totalScore - before.totalScore;
    const oldDns = dnsTime(before);
    const oldStart = before.metrics.ttfbMs;
    if (outcome === 'no_change') {
      const detail = before.bottleneck === 'dns' && dns !== null && oldDns !== null
        ? `查网址用了 ${dns} ms`
        : `上次评分 ${before.totalScore} 分`;
      return { title: '变化不明显', detail };
    }
    if (before.bottleneck === 'dns' && start !== null && oldStart !== null) {
      const faster = start < oldStart;
      const dnsComparable = dns !== null && oldDns !== null && (faster ? dns < oldDns : dns > oldDns);
      if (start !== oldStart && (faster ? delta > 0 : delta < 0)) {
        const diff = dnsComparable ? oldDns - dns : oldStart - start;
        return {
          title: faster ? '打开网页更快了' : '打开网页更慢了',
          detail: `${dnsComparable ? '查网址' : '首包'}${faster ? '少' : '多'}等了 ${Math.abs(diff)} ms`,
          ...(dnsComparable && report.origin === 'preset' && faster && {
            headline: `查网址从 ${oldDns} ms 降至 ${dns} ms`,
            summary: `首包耗时从 ${oldStart} ms 降至 ${start} ms，网络评分提高了 ${delta} 分。`,
          }),
        };
      }
    }
    if (before.bottleneck === 'proxy' && before.metrics.domesticLatencyMs !== null &&
        m.domesticLatencyMs !== null && m.domesticLatencyMs !== before.metrics.domesticLatencyMs) {
      const change = m.domesticLatencyMs - before.metrics.domesticLatencyMs;
      return { title: change < 0 ? '国内响应更快了' : '国内响应更慢了', detail: `延迟${change < 0 ? '降低' : '增加'} ${Math.abs(change)} ms` };
    }
    if (before.bottleneck === 'ipv6' && start !== null && oldStart !== null && start !== oldStart) {
      return { title: start < oldStart ? '首包响应更快了' : '首包响应更慢了', detail: `首包用了 ${start} ms` };
    }
    if (before.primaryKey === 'stability' && ping !== null && before.metrics.pingMedianMs !== null &&
        ping !== before.metrics.pingMedianMs) {
      return { title: ping < before.metrics.pingMedianMs ? '连接延迟降低' : '连接延迟升高', detail: `中位延迟 ${ping} ms` };
    }
    return {
      title: delta > 0 ? '网络表现改善' : delta < 0 ? '本次评分下降' : '评分与上次相同',
      detail: delta ? `比上次${delta > 0 ? '高' : '低'} ${Math.abs(delta)} 分` : `两次都是 ${totalScore} 分`,
    };
  }

  if (primaryKey === 'bandwidth') {
    const down = report.manualBandwidth?.downMbps ?? m.downMbps;
    return {
      title: '可用带宽偏低',
      detail: down === null ? '未测到下载速度' : `${report.manualBandwidth ? '手填下载' : '下载'} ${down.toFixed(1)} Mbps`,
    };
  }

  switch (bottleneck) {
    case 'dns': {
      const dnsDominates = dns !== null && start !== null && start >= dns && dns >= start / 2;
      if (dnsDominates || (start === null && dns !== null)) {
        const stable = measured.some((d) => d.key === 'stability' && d.score !== null && d.score >= 85);
        return {
          title: '网页打开偏慢',
          detail: `查网址用了 ${dns} ms`,
          ...(dnsDominates && !report.interruptedByVisibility && {
            headline: '优先检查 DNS 设置',
            summary: `查网址占了首包耗时的 ${Math.round(dns / start * 100)}%${stable ? '，连接本身很稳定' : ''}。`,
          }),
        };
      }
      return { title: '网页响应偏慢', detail: start === null ? '未测到首包时间' : `首包用了 ${start} ms` };
    }
    case 'proxy':
      return {
        title: m.domesticDetourSuspected ? '国内线路疑似绕行' : '国内线路待检查',
        detail: m.domesticLatencyMs === null ? '缺少国内延迟读数' : `国内延迟 ${m.domesticLatencyMs} ms`,
      };
    case 'ipv6':
      return {
        title: 'IPv6 连接异常',
        detail: m.ipv6TimeoutMs !== null ? `等待超时 ${m.ipv6TimeoutMs} ms` :
          m.ipv6CrossRegion ? '双栈出口地区不同' : '未测到响应时间',
      };
    case 'stability': {
      if (m.loadDeltaMs !== null && m.loadDeltaMs > 0 &&
          measured.some((d) => d.key === 'bufferbloat' && d.score !== null && d.score < 65)) {
        return { title: '满载时容易卡顿', detail: `延迟增加 ${m.loadDeltaMs} ms` };
      }
      if (m.pingTimeouts > 0) return { title: '连接不稳定', detail: `检测到 ${m.pingTimeouts} 次超时` };
      return {
        title: m.pingSpikes ? '连接有波动' : '连接延迟偏高',
        detail: ping === null ? '缺少延迟读数' : `中位延迟 ${ping} ms`,
      };
    }
    case 'healthy':
      if (measured.length > 0 && measured.every((d) => d.score !== null && d.score >= 90)) {
        return {
          title: '网络很流畅',
          detail: `${measured.length} 项得分都在 90 以上`,
          ...(report.origin === 'preset' && ping !== null && dns !== null && {
            headline: '连接稳定，暂无需调整',
            summary: `查网址用时 ${dns} ms，连接延迟 ${ping} ms，未发现明显瓶颈。`,
          }),
        };
      }
      return { title: '基础连接良好', detail: ping !== null ? `中位延迟 ${ping} ms` : count };
  }
}
