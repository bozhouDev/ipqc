#!/usr/bin/env python3
"""
Unit tests for scripts/eval/judge.py and scripts/eval/analyze.py.

Run with:
  python3 -m unittest discover -s scripts/eval -v
"""

from __future__ import annotations

import datetime as dt
import json
import os
import sys
import tempfile
import unittest

EVAL_DIR = os.path.dirname(os.path.abspath(__file__))
if EVAL_DIR not in sys.path:
    sys.path.insert(0, EVAL_DIR)

import analyze  # noqa: E402
import judge  # noqa: E402


class TestBatchIsolatedCache(unittest.TestCase):
    def test_isolates_by_batch_snapshot_code_version_and_expiry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            t0 = dt.datetime(2026, 12, 10, 2, 0, 0, tzinfo=dt.timezone.utc)
            c_dec = judge.BatchIsolatedCache(
                cache_dir=tmp,
                batch_id="2026-12",
                snapshot_id="2026-12-10",
                code_version="commit-v1",
                default_ttl_hours=24.0,
            )

            fetch_calls = 0

            def fake_fetch():
                nonlocal fetch_calls
                fetch_calls += 1
                return 200, json.dumps({"score": {"value": 90}, "ipType": "residential"})

            # 首次查询写盘，同批次同快照同代码版本未过期时命中缓存
            body1, meta1 = c_dec.get_or_fetch("ipqc", "198.51.100.1", fake_fetch, now=t0)
            self.assertIsNotNone(body1)
            self.assertFalse(meta1["cached"])
            self.assertEqual(fetch_calls, 1)

            body2, meta2 = c_dec.get_or_fetch(
                "ipqc",
                "198.51.100.1",
                fake_fetch,
                now=t0 + dt.timedelta(hours=12),
            )
            self.assertTrue(meta2["cached"])
            self.assertEqual(body2, body1)
            self.assertEqual(fetch_calls, 1)

            # 过期后绝不复用缓存
            _, meta_exp = c_dec.get_or_fetch(
                "ipqc",
                "198.51.100.1",
                fake_fetch,
                now=t0 + dt.timedelta(hours=25),
            )
            self.assertFalse(meta_exp["cached"])
            self.assertEqual(fetch_calls, 2)

            # 新月批次绝不复用上月缓存（修复原脚本核心 Bug）
            c_jan = judge.BatchIsolatedCache(
                cache_dir=tmp,
                batch_id="2027-01",
                snapshot_id="2026-12-10",
                code_version="commit-v1",
                default_ttl_hours=24.0,
            )
            self.assertIsNone(c_jan.get("ipqc", "198.51.100.1", now=t0 + dt.timedelta(hours=1)))

            # 新快照绝不复用旧快照缓存
            c_snap2 = judge.BatchIsolatedCache(
                cache_dir=tmp,
                batch_id="2026-12",
                snapshot_id="2026-12-11",
                code_version="commit-v1",
                default_ttl_hours=24.0,
            )
            self.assertIsNone(c_snap2.get("ipqc", "198.51.100.1", now=t0 + dt.timedelta(hours=1)))

            # 变更 code_version 后本站 ipqc 缓存立即失效
            c_code2 = judge.BatchIsolatedCache(
                cache_dir=tmp,
                batch_id="2026-12",
                snapshot_id="2026-12-10",
                code_version="commit-v2",
                default_ttl_hours=24.0,
            )
            self.assertIsNone(c_code2.get("ipqc", "198.51.100.1", now=t0 + dt.timedelta(hours=1)))

    def test_enforces_72h_max_ttl_for_external_sources_and_forbids_ipapi_is(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            t0 = dt.datetime(2026, 12, 10, 0, 0, 0, tzinfo=dt.timezone.utc)
            cache = judge.BatchIsolatedCache(
                cache_dir=tmp,
                batch_id="2026-12",
                snapshot_id="2026-12-10",
                code_version="v1",
                default_ttl_hours=240.0,  # 试图设置 10 天
            )
            env = cache.put("proxycheck", "198.51.100.5", 200, "{}", now=t0)
            # 外部商业源强制封顶 <= 72 小时
            self.assertEqual(env["expires_at"], "2026-12-13T00:00:00Z")
            self.assertIsNone(
                cache.get("proxycheck", "198.51.100.5", now=t0 + dt.timedelta(hours=73))
            )

            with self.assertRaises(ValueError):
                cache.entry_path("ipapi.is", "198.51.100.5")


class TestJudgeCompareProxycheck(unittest.TestCase):
    def test_compare_proxycheck_queries_isolated_off_and_on_buckets(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cache = judge.BatchIsolatedCache(
                cache_dir=tmp,
                batch_id="2026-12",
                snapshot_id="2026-12-10",
                code_version="v1",
            )
            seen_urls = []

            def fake_http(url: str, headers=None, timeout=30, data=None):
                seen_urls.append(url)
                if "proxycheck=0" in url:
                    return 200, json.dumps(
                        {
                            "score": {"value": 92, "label": "极度纯净", "breakdown": []},
                            "ipType": "datacenter",
                            "flags": {"isVpn": False, "isProxy": False, "isTor": False},
                            "cacheStatus": "hit",
                        }
                    )
                if "proxycheck=1" in url:
                    return 200, json.dumps(
                        {
                            "score": {"value": 58, "label": "偏杂", "breakdown": []},
                            "ipType": "datacenter",
                            "flags": {
                                "isVpn": True,
                                "vpnProvider": "TunnelBear",
                                "vpnProviderSource": "proxycheck",
                            },
                            "cacheStatus": "hit",
                        }
                    )
                if "offline=1" in url:
                    return 200, json.dumps(
                        {"score": {"value": 95}, "ipType": "datacenter", "flags": {}}
                    )
                return 404, ""

            payload = judge.evaluate_samples(
                samples=[{"ip": "203.0.113.10", "group": "vpn_holdout", "label": "TB US"}],
                cache=cache,
                ipqc_url="https://ipqc.example",
                compare_proxycheck=True,
                skip_sources={"proxycheck", "ipapi_com", "scamalytics", "netcoffee"},
                sleep_sec=0,
                poll_sleep_sec=0,
                http_fn=fake_http,
            )

            self.assertTrue(payload["meta"]["compare_proxycheck"])
            row = payload["results"][0]
            self.assertFalse(row["ipqc_off"]["vpn"])
            self.assertTrue(row["ipqc_on"]["vpn"])
            self.assertEqual(row["ipqc_on"]["vpnProvider"], "TunnelBear")
            self.assertTrue(any("proxycheck=0" in u for u in seen_urls))
            self.assertTrue(any("proxycheck=1" in u for u in seen_urls))


class TestAnalyzeMetricsAndBenchmarks(unittest.TestCase):
    def test_three_separate_metrics_and_external_valid_response_ratios(self) -> None:
        rows = [
            # 1. resproxy_next_day: repeat + residential, exact hit + low score
            {
                "ip": "198.51.100.1",
                "group": "resproxy_next_day",
                "label": "Comcast repeat",
                "seen_in_prev_days": True,
                "is_residential": True,
                "ipqc": {"score": 70, "type": "residential", "proxy": True, "resProxy": True},
                "netcoffee": {"trust": 20, "proxy": True, "vpn": False, "tor": False},
                "proxycheck": {"proxy": "yes", "type": "SOCKS5", "risk": 66},
                "scamalytics": {"score": 90, "resProxy": True},
                "ipapi_com": {"proxy": True},
            },
            # 2. resproxy_next_day: first_seen + residential, only non-scored avastel1d hint (NOT exact_match, NOT any_anon)
            {
                "ip": "198.51.100.2",
                "group": "resproxy_next_day",
                "label": "Comcast first_seen",
                "seen_in_prev_days": False,
                "is_residential": True,
                "ipqc": {
                    "score": 82,  # low_score (<90), but NO anon flag!
                    "type": "residential",
                    "proxy": False,
                    "avastel1d": {"matched": True, "source": "avastel_1d", "lastObserved": "2026-12-10"},
                },
                "netcoffee": {"trust": 30, "proxy": True, "vpn": False, "tor": False},
                "proxycheck": {"err": "timeout"},  # invalid response -> denominator excludes it
                "scamalytics": {"err": "fetch"},
                "ipapi_com": {"proxy": False},
            },
            # 3. isp_dc_proxy: ipqc hits VPN (any_anon=True, exact_match=False), netcoffee hits proxy
            {
                "ip": "198.51.100.3",
                "group": "isp_dc_proxy",
                "label": "ISP proxy",
                "ipqc": {"score": 60, "type": "datacenter", "vpn": True, "proxy": False},
                "netcoffee": {"trust": 10, "proxy": True, "vpn": False, "tor": False},
                "proxycheck": {"proxy": "yes", "type": "VPN", "risk": 66},  # generic VPN without operator -> mapped=False
                "scamalytics": {"score": 100, "publicProxy": True},
                "ipapi_com": {"proxy": True},
            },
            # 4. isp_dc_proxy: ipqc misses, netcoffee hits -> triggers D6 advisory
            {
                "ip": "198.51.100.4",
                "group": "isp_dc_proxy",
                "label": "DC proxy",
                "ipqc": {"score": 85, "type": "datacenter", "vpn": False, "proxy": False},
                "netcoffee": {"trust": 15, "proxy": True, "vpn": False, "tor": False},
                "proxycheck": {"proxy": "no", "type": "Hosting", "risk": 0},
                "scamalytics": {"score": 80, "publicProxy": True},
                "ipapi_com": {"proxy": True},
            },
            # 5. new_tor: netcoffee has 1 failed response out of 2
            {
                "ip": "198.51.100.5",
                "group": "new_tor",
                "label": "Tor 1",
                "ipqc": {"score": 25, "type": "datacenter", "tor": True},
                "netcoffee": {"trust": 0, "tor": True, "proxy": False, "vpn": False},
                "proxycheck": {"proxy": "yes", "type": "TOR", "risk": 100},
                "scamalytics": {"score": 100, "tor": True},
                "ipapi_com": {"proxy": True},
            },
            {
                "ip": "198.51.100.6",
                "group": "new_tor",
                "label": "Tor 2",
                "ipqc": {"score": 25, "type": "datacenter", "tor": True},
                "netcoffee": {"err": "timeout"},
                "proxycheck": {"proxy": "yes", "type": "TOR", "risk": 100},
                "scamalytics": {"score": 100, "tor": True},
                "ipapi_com": {"proxy": True},
            },
            # 6. vpn_holdout: 1 clean, 1 contaminated (overlapping with X4BNet)
            {
                "ip": "198.51.100.7",
                "group": "vpn_holdout",
                "vendor": "TunnelBear",
                "label": "TunnelBear US",
                "ipqc": {"score": 55, "type": "datacenter", "vpn": True},
                "netcoffee": {"trust": 40, "vpn": True, "proxy": False, "tor": False},
                "proxycheck": {"proxy": "yes", "type": "VPN", "operator": "TunnelBear", "risk": 73},
                "scamalytics": {"score": 60, "vpn": True},
                "ipapi_com": {"proxy": True},
            },
            {
                "ip": "198.51.100.8",
                "group": "vpn_holdout",
                "vendor": "CyberGhost",
                "label": "CyberGhost leaked",
                "in_x4bnet": True,
                "ipqc": {"score": 55, "type": "datacenter", "vpn": True, "offVpnProvider": "X4BNet VPN"},
                "netcoffee": {"trust": 40, "vpn": True, "proxy": False, "tor": False},
                "proxycheck": {"proxy": "yes", "type": "VPN", "operator": "CyberGhost", "risk": 73},
                "scamalytics": {"score": 60, "vpn": True},
                "ipapi_com": {"proxy": True},
            },
            # 7. control: same_isp (ASN mismatch) + clean_dc
            {
                "ip": "198.51.100.9",
                "group": "control",
                "subgroup": "same_isp",
                "label": "HGC sample",
                "expected_asn": 9304,
                "ipqc": {"score": 96, "type": "residential", "asn": 12345, "asnOrg": "Wrong ISP"},
                "netcoffee": {"trust": 98, "vpn": False, "proxy": False, "tor": False},
            },
            {
                "ip": "198.51.100.10",
                "group": "control",
                "subgroup": "clean_dc",
                "label": "Clean AWS",
                "expected_asn": 16509,
                "ipqc": {"score": 82, "type": "datacenter", "asn": 16509, "asnOrg": "Amazon"},
                "netcoffee": {"trust": 80, "vpn": False, "proxy": False, "tor": False},
            },
            # 8. competitor_spotcheck
            {
                "ip": "198.51.100.11",
                "group": "competitor_spotcheck",
                "label": "Missed sample",
                "ippure": "high_risk",
                "ipok": "datacenter",
                "ipqc": {"score": 92, "type": "residential"},
            },
        ]

        report = analyze.analyze_evaluation(
            rows=rows,
            meta={"batch_id": "2026-12", "snapshot_id": "2026-12-10", "code_version": "abc1234"},
            known_vpn_providers={"cyberghost"},
            prev_history={"resproxy_first_seen_lag_months": 1},
        )

        # 三种口径严格分开：resproxy_next_day 2 条里 1 判对、1 任一匿名、2 低分、1 仅提示
        res_m = report["group_metrics"]["resproxy_next_day"]
        self.assertEqual(res_m["ipqc"]["exact_match"], 1)
        self.assertEqual(res_m["ipqc"]["any_anon"], 1)
        self.assertEqual(res_m["ipqc"]["low_score"], 2)
        self.assertEqual(res_m["ipqc"]["non_scored_hints"], 1)
        # 外部源严格按 命中数 / 有效响应数 / 样本数
        self.assertEqual(res_m["external"]["proxycheck_raw"]["str"], "1/1/2")
        self.assertEqual(res_m["external"]["proxycheck_mapped"]["any_anon_str"], "0/1/2")
        self.assertEqual(res_m["external"]["scamalytics_ref"]["any_anon_str"], "1/1/2")

        # resproxy_next_day 自动拆分 repeat / first_seen / residential
        self.assertIn("resproxy_next_day:repeat", report["group_metrics"])
        self.assertIn("resproxy_next_day:first_seen", report["group_metrics"])
        self.assertIn("resproxy_next_day:residential", report["group_metrics"])
        self.assertEqual(report["group_metrics"]["resproxy_next_day:first_seen"]["ipqc"]["exact_match"], 0)

        # isp_dc_proxy 判对=0，任一匿名=1，低分=1
        isp_m = report["group_metrics"]["isp_dc_proxy"]
        self.assertEqual(isp_m["ipqc"]["exact_match"], 0)
        self.assertEqual(isp_m["ipqc"]["any_anon"], 1)
        self.assertEqual(isp_m["ipqc"]["low_score"], 1)

        # new_tor net.coffee 有效响应数为 1/2 -> 1/1/2
        tor_m = report["group_metrics"]["new_tor"]
        self.assertEqual(tor_m["external"]["netcoffee"]["exact_str"], "1/1/2")

        # vpn_holdout 留出重叠检测抓出 CyberGhost / in_x4bnet
        self.assertEqual(report["vpn_holdout_audit"]["contaminated_count"], 1)
        self.assertEqual(report["vpn_holdout_audit"]["clean_count"], 1)

        # control 核对 ASN 抓出 9304 != 12345，并报“2 个里误报 0 个（不宣称误报率为 0）”
        self.assertEqual(len(report["control_audit"]["asn_mismatches"]), 1)
        self.assertIn("2 个里误报 0 个", report["control_audit"]["summary_text"])

        # net.coffee 及格线判断：isp_dc_proxy (1/2 < 2/2) 与 resproxy first_seen (0/1 < 1/1) 落后
        bm = report["netcoffee_benchmark"]
        self.assertFalse(bm["overall_passed"])
        by_group = {c["group"]: c for c in bm["comparisons"]}
        self.assertFalse(by_group["isp_dc_proxy"]["passed"])
        self.assertTrue(by_group["new_tor"]["passed"])
        self.assertTrue(by_group["vpn_holdout"]["passed"])
        self.assertTrue(by_group["control"]["passed"])
        self.assertTrue(any("D6" in a for a in bm["advisories"]))
        self.assertTrue(any("3.2 重启触发" in a for a in bm["advisories"]))

        # Markdown 报告包含 net.coffee 及格线与 Scamalytics/ip-api 参考标注
        md = analyze.render_markdown_report(report)
        self.assertIn("net.coffee", md)
        self.assertIn("Scamalytics(参考)", md)
        self.assertIn("ip-api(参考)", md)
        self.assertIn("仅内部参考", md)

    def test_compare_proxycheck_delta_and_10pct_downgrade_rule(self) -> None:
        # 20 个 vpn_holdout：关闭命中 18 个，开启命中 19 个 -> 增量 1/20 = 5% < 10%
        rows = []
        for i in range(20):
            hit_off = i < 18
            hit_on = i < 19
            rows.append(
                {
                    "ip": f"198.51.100.{i + 1}",
                    "group": "vpn_holdout",
                    "vendor": "TunnelBear",
                    "label": f"TB #{i}",
                    "ipqc_off": {"score": 55 if hit_off else 85, "type": "datacenter", "vpn": hit_off},
                    "ipqc_on": {
                        "score": 55 if hit_on else 85,
                        "type": "datacenter",
                        "vpn": hit_on,
                        "unavailableSources": [{"id": "proxycheck", "reason": "quota_exhausted"}]
                        if i == 19
                        else [],
                    },
                    "ipqc": {"score": 55 if hit_on else 85, "type": "datacenter", "vpn": hit_on},
                }
            )
        # 加上对照组 2 个：开启后多误伤 1 个
        rows.append(
            {
                "ip": "203.0.113.1",
                "group": "control",
                "label": "Clean ISP",
                "ipqc_off": {"score": 96, "type": "residential", "vpn": False},
                "ipqc_on": {"score": 58, "type": "residential", "vpn": True},
                "ipqc": {"score": 58, "type": "residential", "vpn": True},
            }
        )

        # 第 1 个月增量 < 10% -> watch_first_month
        cmp_m1 = analyze.compare_proxycheck_modes(rows, prev_history=None)
        self.assertEqual(cmp_m1["summary"]["extra_exact_hits"], 1)
        self.assertEqual(cmp_m1["summary"]["extra_false_positives"], 1)
        self.assertEqual(cmp_m1["summary"]["extra_unavailable"], 1)
        self.assertAlmostEqual(cmp_m1["downgrade_hint"]["vpn_holdout_incremental_rate"], 0.05)
        self.assertTrue(cmp_m1["downgrade_hint"]["below_10pct_this_month"])
        self.assertEqual(cmp_m1["downgrade_hint"]["action"], "watch_first_month")

        # 连续第 2 个月增量 < 10% -> downgrade_to_fallback_only
        cmp_m2 = analyze.compare_proxycheck_modes(
            rows, prev_history={"proxycheck_vpn_inc_below_10pct_months": 1}
        )
        self.assertEqual(cmp_m2["downgrade_hint"]["action"], "downgrade_to_fallback_only")
        self.assertIn("仅在自有库未命中时才调", cmp_m2["downgrade_hint"]["message"])

        # 若增量为 20% (>= 10%) -> keep_active
        rows_high_lift = [
            {
                "ip": f"198.51.100.{i + 1}",
                "group": "vpn_holdout",
                "ipqc_off": {"score": 85, "type": "datacenter", "vpn": i < 5},
                "ipqc_on": {"score": 55, "type": "datacenter", "vpn": i < 7},
            }
            for i in range(10)
        ]
        cmp_keep = analyze.compare_proxycheck_modes(rows_high_lift)
        self.assertEqual(cmp_keep["downgrade_hint"]["action"], "keep_active")
        self.assertFalse(cmp_keep["downgrade_hint"]["below_10pct_this_month"])

    def test_cli_arg_parsers_build_and_format_help(self) -> None:
        self.assertIn("--batch-id", judge.build_arg_parser().format_help())
        self.assertIn("--compare-proxycheck", analyze.build_arg_parser().format_help())


if __name__ == "__main__":
    unittest.main()
