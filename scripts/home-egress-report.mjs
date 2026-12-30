#!/usr/bin/env node
// 只读汇总手机首页的网络计时。原始事件仅在内存中对账，不写入实验缓存或日志。
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { egressFields, homeProbeIds, probeBuckets } from '../src/lib/analytics/egress-fields.mjs';
import { createUmamiClient, loadExternalCredentials } from './lib/ab/umami-client.mjs';

const fields = Object.entries(egressFields);
const minGroup = 5;
const count = (n) => n > 0 && n < minGroup ? '<5' : String(n);

function percentile(values, fraction) {
  if (values.length < minGroup) return '—';
  const rank = Math.ceil(values.length * fraction);
  const sorted = values.map(value => probeBuckets.indexOf(value)).sort((a, b) => a - b);
  return probeBuckets[sorted[rank - 1]];
}

function rate(n, total) {
  if (total < minGroup || (n > 0 && n < minGroup) || (n < total && total - n < minGroup)) return '—';
  return (100 * n / total).toFixed(1) + '%';
}

export function summarizeProbes(events, mode) {
  const groups = new Map(homeProbeIds.map(id => [id, {
    id, wait: [], run: [], deadlines: 0, timedOut: 0, missing: 0, last: 0,
    slowWait: [], slowRun: [], isolated: 0,
  }]));
  for (const { props: p, urlPath } of events) {
    if (urlPath !== '/' || !p || Object.keys(p).length !== fields.length ||
        !fields.every(([k, values]) => values.includes(p[k]))) {
      throw new Error('Unexpected timing schema');
    }
    if (p.queue_mode !== mode) continue;
    // 随机样本给出各项的日常分布。末项刻意偏向慢任务，绝不能并回抽样分母。
    const sample = groups.get(p.probe_id);
    sample.wait.push(p.probe_wait);
    sample.run.push(p.probe_run);
    const timeouts = Number(p.probe_end.split('_t')[1] ?? 0);
    sample.deadlines += timeouts;
    if (timeouts > 0) sample.timedOut++;
    if (p.probe_end.startsWith('missing')) sample.missing++;

    const tail = groups.get(p.tail_id);
    tail.last++;
    if (p.scan_tail === 'egress' && ['8-12s', '12s+'].includes(p.scan_bucket)) {
      tail.slowWait.push(p.tail_wait);
      tail.slowRun.push(p.tail_run);
      if (probeBuckets.indexOf(p.tail_gap) >= probeBuckets.indexOf('1-2s')) tail.isolated++;
    }
  }
  return [...groups.values()].filter(row => row.wait.length || row.last)
    .sort((a, b) => b.isolated - a.isolated || b.slowWait.length - a.slowWait.length || b.last - a.last);
}

export function formatProbeReport(events) {
  if (!events.length) return '没有收到手机首页计时事件，不能据此判断没有慢请求。';
  const lines = [
    '仅统计全程前台的手机宽度首页实时自检完检，每轮等概率抽一项，另记录出口组最后一项。',
    '排队含等待任务调度和请求名额，执行含读取和备用来源。P90 显示耗时区间。',
    '超时率按样本中发生过超时的任务计，次数按来源计。备用成功也可出现超时。未取得结果另计。',
    '慢轮指整轮至少 8 秒且出口组最后结束。末两项间隔只比较出口组内部，不能当作可节省的时间。',
    '不足 5 条的计数显示 <5，比例或分位数样本不足时显示 —。',
  ];
  for (const mode of egressFields.queue_mode) {
    const rows = summarizeProbes(events, mode);
    const n = rows.reduce((sum, row) => sum + row.wait.length, 0);
    if (!n) continue;
    lines.push('', '## ' + (mode === 'pooled' ? '手机并发队列' : '保守队列') + ' · ' + count(n) + ' 轮');
    if (n < minGroup) continue;
    lines.push('| 项目 | 抽中 | 排队 P90 | 执行 P90 | 超时率 | 超时次数 | 无结果率 | 最后结束 | 慢轮末项 | 其中间隔 ≥1 秒 | 慢轮末项排队中位 | 慢轮末项执行中位 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const r of rows) {
      const total = r.wait.length;
      lines.push('| ' + [r.id, count(total), percentile(r.wait, 0.9), percentile(r.run, 0.9),
        rate(r.timedOut, total), total && (r.timedOut === 0 || r.timedOut >= minGroup) ? count(r.deadlines) : '—',
        rate(r.missing, total), count(r.last), count(r.slowWait.length), count(r.isolated),
        percentile(r.slowWait, 0.5), percentile(r.slowRun, 0.5)].join(' | ') + ' |');
    }
  }
  return lines.join('\n');
}

export function formatReportWaits(events) {
  const byResult = new Map();
  for (const { props: p } of events) {
    if (p.page !== 'home' || p.mode !== 'self' || p.source !== 'live' ||
        !probeBuckets.includes(p.after_report_bucket) ||
        !['complete', 'failed', 'pagehide', 'navigation', 'replaced', 'retest'].includes(p.result)) continue;
    if (!byResult.has(p.result)) byResult.set(p.result, []);
    byResult.get(p.result).push(p.after_report_bucket);
  }
  const lines = ['## 首份报告返回后到本轮结束或中断', '',
    '按有等待区间的手机首页实时记录统计，含中途切后台。中断只计已等待时间，与前台完检分母分开。',
    '| 结束原因 | 记录数 | 中位 | P90 |', '|---|---:|---:|---:|'];
  for (const [reason, waits] of byResult) {
    lines.push('| ' + [reason, count(waits.length), percentile(waits, 0.5), percentile(waits, 0.9)].join(' | ') + ' |');
  }
  return byResult.size ? lines.join('\n') : '未收到首份报告后的等待区间。';
}

async function main() {
  const { values } = parseArgs({ options: {
    hours: { type: 'string', default: '72' }, waits: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  const hours = Number(values.hours);
  if (values.help || !Number.isInteger(hours) || hours < 1 || hours > 72) {
    console.log('node scripts/home-egress-report.mjs [--hours 1..72] [--waits]  默认近 72 小时，预留 5 分钟采集缓冲。--waits 另查首份报告后的等待时间。');
    if (!values.help) process.exitCode = 1;
    return;
  }
  const end = Math.floor(Date.now() / 60000 - 5) * 60000;
  const start = end - hours * 3600000;
  const client = createUmamiClient(loadExternalCredentials());
  await client.authenticate();
  const read = async (name) => {
    const result = await client.fetchReconciledEventsRange(name, start, end, 1000);
    if (!result.ok) throw new Error('Incomplete timing result');
    return result.events;
  };
  const shanghai = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });
  const report = formatProbeReport(await read('home_egress_timing'));
  const waits = values.waits ? formatReportWaits(await read('scan_result')) : '';
  console.log('# 手机首页出口核验 · 北京时间 ' + shanghai.format(start) + ' 至 ' + shanghai.format(end) + '，不含终点');
  console.log(report);
  if (waits) console.log('\n' + waits);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('计时事件读取或校验失败，未输出部分结果。', error.code ?? '');
    process.exitCode = 1;
  });
}
