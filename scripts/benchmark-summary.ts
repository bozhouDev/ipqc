// pnpm exec tsx scripts/benchmark-summary.ts · 仅输出分组计数，不发布样本 IP。
import fs from 'node:fs';
import path from 'node:path';
import { parseIp } from '../src/lib/datasets/ip-utils';
import { DatasetStore } from '../src/lib/datasets/store';
import { evaluateIpReport, SCORING_MODEL_VERSION } from '../src/lib/scoring';
import samples from '../src/lib/scoring/__tests__/fixtures/benchmark-ips.json';

const dir = process.env.IPQC_DATA_DIR?.trim() || path.resolve('data');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const store = new DatasetStore(dir);
store.forceReload();
const groups: Record<string, { total: number; type: number; score: number }> = {};
for (const sample of samples.ips) {
  const parsed = parseIp(sample.ip);
  if (!parsed) throw new Error('Invalid fixture');
  const report = evaluateIpReport({ parsed, offline: store.lookup(parsed) });
  const group = (groups[sample.category] ??= { total: 0, type: 0, score: 0 });
  group.total++;
  if (sample.allowed_types.includes(report.ipType)) group.type++;
  const [min, max] = sample.expected_score_range;
  if (report.score.value !== null && report.score.value >= min && report.score.value <= max)
    group.score++;
}
const summary = {
  runDate: new Date().toISOString().slice(0, 10),
  dataDate: manifest.builtAt.slice(0, 10),
  rules: SCORING_MODEL_VERSION,
  fixture: samples.version,
  total: samples.ips.length,
  groups,
};
fs.writeFileSync('src/lib/tools/benchmark.json', JSON.stringify(summary, null, 2) + '\n');
