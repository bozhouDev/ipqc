import { describe, expect, it } from 'vitest';
import { getPresetReport, getPresetRetestComparison } from '../network-boost-presets';
import { getScoreReadout } from '../network-boost-readout';

describe('网络评分区的检测结论与读数', () => {
  const dns = getPresetReport('hotel-dns');

  it('初测使用查网址耗时，复测使用两次测量的差值', () => {
    expect(getScoreReadout(dns, null)).toMatchObject({
      title: '网页打开偏慢',
      detail: '查网址用了 420 ms',
      headline: '优先检查 DNS 设置',
      summary: '查网址占了首包耗时的 75%，连接本身很稳定。',
    });
    const retest = getPresetRetestComparison('hotel-dns');
    expect(getScoreReadout(retest.after, retest)).toMatchObject({
      title: '打开网页更快了',
      detail: '查网址少等了 382 ms',
    });
    const worse = getPresetRetestComparison('hotel-dns', 'worse');
    expect(getScoreReadout(worse.after, worse).detail).toBe('查网址多等了 160 ms');
  });

  it('未获得精确 DNS 时间时，不把首包或图表中的回退值说成 DNS 耗时', () => {
    const report = { ...dns, metrics: { ...dns.metrics, dnsExactTiming: false } };
    expect(getScoreReadout(report, null)).toEqual({ title: '网页响应偏慢', detail: '首包用了 560 ms' });
    expect(getScoreReadout({ ...report, metrics: { ...report.metrics, ttfbMs: null } }, null).detail)
      .toBe('未测到首包时间');
    const retest = getPresetRetestComparison('hotel-dns');
    expect(getScoreReadout(retest.after, { ...retest, before: report }).detail).toBe('首包少等了 381 ms');
  });

  it('切换网络或数据缺失时不展示提分和耗时差', () => {
    const retest = getPresetRetestComparison('hotel-dns');
    for (const basis of ['different', 'incomplete'] as const) {
      expect(getScoreReadout(retest.after, { ...retest, basis }).title).toBe('仅看本次结果');
    }
    expect(getScoreReadout({ ...dns, totalScore: null, measuredCount: 0 }, null).title).toBe('暂未评分');
    expect(getScoreReadout(retest.after, { ...retest, change: 'switched' }).title).toBe('仅看本次结果');
  });

  it('区分满载延迟、省流模式和手填带宽', () => {
    const full = getPresetReport('upload-bloat');
    const light = getPresetReport('upload-bloat', { includesSpeedTest: false });
    expect(getScoreReadout(full, null).detail).toBe('延迟增加 434 ms');
    expect(getScoreReadout(light, null).detail).toBe('中位延迟 186 ms');
    const manual = getPresetReport('healthy', {
      includesSpeedTest: false,
      manualBandwidth: { down: 2, unit: 'Mbps' },
    });
    expect(getScoreReadout({ ...manual, primaryKey: 'bandwidth' }, null).detail).toBe('手填下载 2.0 Mbps');
  });

  it('缺少线路读数时不补默认时长，高分按实际计分项显示', () => {
    const proxy = getPresetReport('proxy-detour');
    expect(getScoreReadout(proxy, null).detail).toBe('国内延迟 245 ms');
    const ipv6 = getPresetReport('ipv6-blackhole');
    expect(getScoreReadout(ipv6, null).detail).toBe('等待超时 2100 ms');
    expect(getScoreReadout({ ...ipv6, metrics: { ...ipv6.metrics, ipv6TimeoutMs: null } }, null).detail)
      .not.toMatch(/ms/);
    for (const includesSpeedTest of [true, false]) {
      const healthy = getPresetReport('healthy', { includesSpeedTest });
      expect(getScoreReadout(healthy, null).detail).toBe(`${includesSpeedTest ? 5 : 3} 项得分都在 90 以上`);
    }
  });
});
