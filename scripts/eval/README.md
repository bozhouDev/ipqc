# IPQC 月度评估自动化套件（Plan B 第 4 节 / 批次 4）

本目录承接并升级原 `docs/research/竞品漏检实测-2026-12-10/` 的评估脚本，用于每月固定快照、固定代码版本、严格隔离缓存的盲测评估与外部源去留决策。

## 合规与 3.0 隔离红线

1. **绝不复用过期/跨月缓存**：`judge.py` 强制按 `(batch_id, snapshot_id, source, ip)` 分目录保存原始缓存，并在缓存信封中记录 `code_version`、`observed_at` 与 `expires_at`（外部商业源 TTL 强制封顶 ≤ 72 小时）。跨批次、跨快照、更换代码版本或过期均自动重查，绝不拿上个月响应评价本月版本。
2. **默认缓存路径隔离**：缓存默认写入 `.cache/eval/`（已在 `.gitignore` 中），与 `data/` 完全分离，绝不随公开发布包备份。
3. **禁止调用 `ipapi.is`**：遵守 D1 与 3.0 隔离规则，评估脚本绝不请求 `ipapi.is`；所有外部裁判结果仅用于内部对标，严禁回写自有库或人工名单。
4. **封存评估集原则**：若某月样本被打开分析并用于修复规则，该批样本即转为回归集，下月重新抽取新的盲测样本。

## 六组月度样本格式

样本文件为 JSON 数组，每项包含 `ip`、`group`、`label` 及按组可选元数据：

| 组名（`group`） | 建议规模 | 关键元数据字段 | 评估说明 |
|---|---|---|---|
| `resproxy_next_day` | 50 | `seen_in_prev_days`（或 `first_seen`）、`is_residential` | 用截至第 N 天的库测 avastel 第 N+1 天名单；自动拆分**重复出现 IP**、**首次出现 IP**（3.2 触发指标）与**住宅子集** |
| `isp_dc_proxy` | 20 | `source` | 独立来源的 ISP/机房代理；D6 决策依据（落后于 `net.coffee` 时提示评估 `ip-api Pro`） |
| `vpn_holdout` | 20 | `vendor`（来自留出 2 家不入库厂商）、`in_x4bnet`、`in_curated` | 配合 `--known-vpn-json` 自动校验留出样本是否与 X4BNet、人工名单或公开自有库重叠 |
| `new_tor` | 5 | — | 官方 Tor 出口名单有、SecOps 离线名单无的新增节点 |
| `control` | 30（20 同运营商 + 10 干净机房） | `subgroup`（`same_isp` / `clean_dc`）、`expected_asn` | 自动核对实测 ASN 与 `expected_asn`；固定报告“N 个里误报 M 个”，不宣称误报率为 0 |
| `competitor_spotcheck` | 10 | `ippure`、`ipok` | 从漏检样本中抽查，仅列内部参考 |

## 运行方式

### 1. 采集评估数据（常规模式）

```bash
python3 scripts/eval/judge.py \
  --samples .cache/eval/samples-2026-12.json \
  --batch-id 2026-12 \
  --snapshot-id 2026-12-10 \
  --code-version "$(git rev-parse --short HEAD)" \
  --out .cache/eval/results-2026-12.json
```

### 2. proxycheck 开/关对比模式（`--compare-proxycheck`）

```bash
python3 scripts/eval/judge.py \
  --samples .cache/eval/samples-2026-12.json \
  --batch-id 2026-12 \
  --snapshot-id 2026-12-10 \
  --compare-proxycheck \
  --ipqc-off-url https://staging-no-pc.ipqc.cc \
  --ipqc-on-url https://staging-with-pc.ipqc.cc \
  --out .cache/eval/results-2026-12-compare.json
```

### 3. 生成三种口径与 `net.coffee` 及格线报告

```bash
python3 scripts/eval/analyze.py \
  .cache/eval/results-2026-12-compare.json \
  --compare-proxycheck \
  --known-vpn-json data/own-library-public.json \
  --prev-history .cache/eval/history.json \
  --json-out .cache/eval/report-2026-12.json \
  --md-out .cache/eval/report-2026-12.md
```

### 4. 运行单元测试

```bash
python3 -m unittest discover -s scripts/eval -v
```
