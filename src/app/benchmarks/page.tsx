import Link from 'next/link';
import { ToolShell, toolMetadata } from '@/components/tools/ToolPage';
import data from '@/lib/tools/benchmark.json';
import s from '@/components/tools/tools.module.css';

const title = 'IP 评分基准测试';
const intro =
  '用固定样本复查网络分类和分数区间。结果只衡量本版离线规则是否符合预期，不代表全网识别准确率。';
export const metadata = toolMetadata('benchmarks', title, intro);
const labels: Record<keyof typeof data.groups, string> = {
  residential: '住宅宽带',
  infrastructure: '网络基础设施',
  mobile: '移动网络',
  datacenter_clean: '低风险机房',
  datacenter_dirty: '有滥用记录的机房',
  proxy_airport: '共享代理',
  vpn: 'VPN',
  tor: 'Tor',
  blacklist_high: '高风险名单',
  dns_cdn: '公共 DNS 与 CDN',
  restricted_residential: '特定地区住宅宽带',
  private_relay: '私密转发',
  backbone_transit: '骨干转接',
  small_isp: '中小运营商',
};

export default function Page() {
  return (
    <ToolShell id="benchmarks" title={title} intro={intro}>
      <div className={s.columns}>
        <section className={s.panel}>
          <h2>
            {data.total} 条固定样本 · {Object.keys(data.groups).length} 类网络
          </h2>
          <p className={s.time}>
            测试 {data.runDate}　数据 {data.dataDate}　评分 {data.rules}　样本 {data.fixture}
          </p>
          <table className={s.table}>
            <thead>
              <tr>
                <th>样本类型</th>
                <th>分类符合</th>
                <th>分数在预期区间</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(data.groups).map(([key, row]) => (
                <tr key={key}>
                  <th>{labels[key as keyof typeof labels]}</th>
                  <td>
                    {row.type} / {row.total}
                  </td>
                  <td>
                    {row.score} / {row.total}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <aside className={s.aside}>
          <h2>这组数据能说明什么？</h2>
          <p>
            同一批地址反复用于规则校准。分类只需落在样本允许的类型集合内，分数只需落在预设区间内。小样本、名单变动和有意选取的边界案例都会影响结果。
          </p>
          <p>
            这里没有独立盲测，也不评估实时名单、浏览器泄露或任何平台的账号风险。可以从开源仓库用同版数据运行
            scripts/benchmark-summary.ts 复算。
          </p>
          <h3>核对结果</h3>
          <Link href="/guides/ip-purity-score-levels">看 7 类样例的扣分明细</Link>
          <Link href="/methodology">评分规则与数据源</Link>
          <Link href="/corrections">提交纠错</Link>
        </aside>
      </div>
    </ToolShell>
  );
}
