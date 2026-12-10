#!/usr/bin/env python3
"""
IPQC 月度评估分析与对标报告脚本（Plan B 第 4 节 / 批次 4）。

功能覆盖：
1. 全部 6 组月度样本：
   - `resproxy_next_day`（自动拆分：全量 / 重复出现 IP / 首次出现 IP / 住宅子集）
   - `isp_dc_proxy`（D6 判断依据）
   - `vpn_holdout`（留出法校验：检测留出厂商/IP 是否与 X4BNet、人工名单或公开自有库重叠）
   - `new_tor`
   - `control`（核对样本 `expected_asn` 与实测 ASN，拆分同运营商对照与干净机房，报“N 个里误报 M 个”）
   - `competitor_spotcheck`（竞品抽查，仅列内部参考）
2. 三种口径严格分开统计：判对（exact_match）/ 任一匿名（any_anon）/ 低分（low_score）。
3. 所有外部源一律输出 `命中数 / 有效响应数 / 样本数`。
4. 支持 `--compare-proxycheck`：比较关闭与开启 proxycheck 的多判对、多误伤、多查不到，
   并按“名单外 VPN 增量 < 10%（连续 2 个月）”规则输出降级判定提示。
5. 生成与 `net.coffee` 并排对标的及格线报告（Scamalytics / ip-api 仅列参考）。

用法：
  python3 scripts/eval/analyze.py results-2026-12.json [--compare-proxycheck] \
    [--known-vpn-json data/own-library-public.json] [--prev-history history.json] \
    [--json-out report.json] [--md-out report.md]
"""

from __future__ import annotations

import argparse
import collections
import json
import os
import sys
from typing import Any, Dict, List, Optional, Set, Tuple

CANONICAL_GROUPS = (
    "resproxy_next_day",
    "isp_dc_proxy",
    "vpn_holdout",
    "new_tor",
    "control",
    "competitor_spotcheck",
)

GROUP_ALIASES = {
    "resproxy_next_day": "resproxy_next_day",
    "resproxy": "resproxy_next_day",
    "resproxy_us": "resproxy_next_day",
    "resproxy_eu": "resproxy_next_day",
    "resproxy_asia": "resproxy_next_day",
    "resproxy_mobile": "resproxy_next_day",
    "resproxy_starlink": "resproxy_next_day",
    "resproxy_intl": "resproxy_next_day",
    "isp_dc_proxy": "isp_dc_proxy",
    "isp_proxy": "isp_dc_proxy",
    "ispproxy": "isp_dc_proxy",
    "dc_proxy": "isp_dc_proxy",
    "dcproxy": "isp_dc_proxy",
    "vpn_holdout": "vpn_holdout",
    "vpn_unlisted": "vpn_holdout",
    "new_tor": "new_tor",
    "tor_new": "new_tor",
    "tor_fresh": "new_tor",
    "control": "control",
    "control_same_isp": "control",
    "control_clean_dc": "control",
    "competitor_spotcheck": "competitor_spotcheck",
    "spotcheck": "competitor_spotcheck",
}

LOW_SCORE_THRESHOLDS = {
    "resproxy_next_day": ("<", 90),
    "isp_dc_proxy": ("<=", 65),
    "vpn_holdout": ("<=", 65),
    "new_tor": ("<=", 65),
    "control": ("<", 90),
    "competitor_spotcheck": ("<", 90),
}

# 与 net.coffee 并排比较的各组核心口径（对应方案 §4 基线表）
BENCHMARK_GROUP_METRIC = {
    "resproxy_next_day": "exact_match",
    "resproxy_next_day:first_seen": "exact_match",
    "isp_dc_proxy": "any_anon",
    "vpn_holdout": "exact_match",
    "new_tor": "exact_match",
    "control": "false_positive",
}


def canonical_group(raw_group: Optional[str]) -> str:
    key = str(raw_group or "unknown").strip().lower()
    return GROUP_ALIASES.get(key, key)


def load_results_file(path: str) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if isinstance(data, list):
        return {}, data
    if isinstance(data, dict) and isinstance(data.get("results"), list):
        return data.get("meta") or {}, data["results"]
    raise ValueError(f"Unsupported results JSON format: {path}")


def is_ipqc_valid(q: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(q, dict) or not q or q.get("err"):
        return False
    return q.get("score") is not None or q.get("type") is not None


def ipqc_any_anon(q: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(q, dict):
        return False
    return any(bool(q.get(k)) for k in ("vpn", "proxy", "resProxy", "tor", "botProxy"))


def ipqc_has_non_scored_hint(q: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(q, dict):
        return False
    a1d = q.get("avastel1d")
    has_a1d = bool(isinstance(a1d, dict) and a1d.get("matched"))
    has_proxy_hint = bool(q.get("proxyHint"))
    return has_a1d or has_proxy_hint


def ipqc_exact_match(group: str, q: Optional[Dict[str, Any]]) -> bool:
    """按样本组定义“判对”（严格区分于任一匿名和低分）。"""
    if not isinstance(q, dict):
        return False
    base = group.split(":")[0]
    if base == "vpn_holdout":
        return bool(q.get("vpn"))
    if base == "new_tor":
        return bool(q.get("tor"))
    if base == "isp_dc_proxy":
        return bool(
            q.get("proxy")
            or q.get("resProxy")
            or q.get("botProxy")
            or q.get("typeReason") == "curated_isp_proxy_asn"
            or q.get("typeLabel") == "ISP 代理段"
        )
    if base == "resproxy_next_day":
        return bool(q.get("proxy") or q.get("resProxy") or q.get("botProxy"))
    if base == "control":
        return ipqc_any_anon(q)
    return ipqc_any_anon(q)


def ipqc_low_score(group: str, q: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(q, dict):
        return False
    score = q.get("score")
    if score is None:
        return False
    base = group.split(":")[0]
    op, threshold = LOW_SCORE_THRESHOLDS.get(base, ("<", 90))
    return (score < threshold) if op == "<" else (score <= threshold)


def ipqc_has_unavailable(q: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(q, dict) or not q or q.get("err"):
        return True
    if q.get("degraded"):
        return True
    unavail = q.get("unavailableSources") or []
    if len(unavail) > 0:
        return True
    return q.get("anonymousOverall") == "partial_unavailable"


def eval_netcoffee(group: str, row: Dict[str, Any]) -> Tuple[bool, bool, bool]:
    """返回 (valid, exact_hit, any_anon_hit)。"""
    nc = row.get("netcoffee")
    if not isinstance(nc, dict) or nc.get("err") or "trust" not in nc:
        return False, False, False
    base = group.split(":")[0]
    is_vpn = bool(nc.get("vpn"))
    is_proxy = bool(nc.get("proxy"))
    is_tor = bool(nc.get("tor"))
    any_anon = is_vpn or is_proxy or is_tor
    if base == "vpn_holdout":
        exact = is_vpn
    elif base == "new_tor":
        exact = is_tor
    elif base in ("resproxy_next_day", "isp_dc_proxy"):
        exact = is_proxy
    else:
        exact = any_anon
    return True, exact, any_anon


def eval_proxycheck(group: str, row: Dict[str, Any]) -> Tuple[bool, bool, bool, bool]:
    """
    返回 (valid, raw_hit, mapped_exact_hit, mapped_any_anon_hit)。
    按 Plan B §2.1 新映射：
    - 带 operator 厂商名的 VPN -> 计入 VPN
    - type == TOR -> 计入 Tor
    - 无厂商名 VPN 泛标 / SOCKS / HTTP -> 不计分（mapped=False）
    """
    pc = row.get("proxycheck")
    if not isinstance(pc, dict) or pc.get("err") or "proxy" not in pc:
        return False, False, False, False
    is_yes = str(pc.get("proxy")).lower() == "yes"
    ptype = str(pc.get("type") or "").strip().upper()
    has_operator = bool(pc.get("operator"))

    mapped_vpn = is_yes and ptype == "VPN" and has_operator
    mapped_tor = is_yes and ptype == "TOR"
    mapped_any = mapped_vpn or mapped_tor

    base = group.split(":")[0]
    if base == "vpn_holdout":
        mapped_exact = mapped_vpn
    elif base == "new_tor":
        mapped_exact = mapped_tor
    else:
        mapped_exact = False  # 住宅/机房代理首月仅提示不计分（§2.1）
    return True, is_yes, mapped_exact, mapped_any


def eval_scamalytics(group: str, row: Dict[str, Any]) -> Tuple[bool, bool, bool]:
    sc = row.get("scamalytics")
    if not isinstance(sc, dict) or sc.get("err") or sc.get("score") is None:
        return False, False, False
    base = group.split(":")[0]
    is_vpn = bool(sc.get("vpn"))
    is_tor = bool(sc.get("tor"))
    is_proxy = any(bool(sc.get(k)) for k in ("publicProxy", "webProxy", "resProxy"))
    any_anon = is_vpn or is_tor or is_proxy
    if base == "vpn_holdout":
        exact = is_vpn
    elif base == "new_tor":
        exact = is_tor
    elif base in ("resproxy_next_day", "isp_dc_proxy"):
        exact = is_proxy
    else:
        exact = any_anon
    return True, exact, any_anon


def eval_ipapi_com(row: Dict[str, Any]) -> Tuple[bool, bool]:
    """ip-api.com 只有单一 proxy 布尔值，无法区分 VPN/Tor/Proxy。返回 (valid, hit)。"""
    ia = row.get("ipapi_com")
    if not isinstance(ia, dict) or ia.get("err") or "proxy" not in ia:
        return False, False
    return True, bool(ia.get("proxy"))


def format_ratio(hits: int, valid: int, total: int) -> str:
    return f"{hits}/{valid}/{total}"


def compute_group_metrics(
    group_name: str,
    rows: List[Dict[str, Any]],
    ipqc_field: str = "ipqc",
) -> Dict[str, Any]:
    total = len(rows)
    ipqc_valid = 0
    exact_hits = 0
    any_anon_hits = 0
    low_score_hits = 0
    hint_hits = 0
    scores: List[float] = []

    nc_valid = nc_exact = nc_any = 0
    pc_valid = pc_raw = pc_mapped_exact = pc_mapped_any = 0
    sc_valid = sc_exact = sc_any = 0
    ia_valid = ia_hit = 0

    for r in rows:
        q = r.get(ipqc_field)
        if is_ipqc_valid(q):
            ipqc_valid += 1
            if ipqc_exact_match(group_name, q):
                exact_hits += 1
            if ipqc_any_anon(q):
                any_anon_hits += 1
            if ipqc_low_score(group_name, q):
                low_score_hits += 1
            if ipqc_has_non_scored_hint(q):
                hint_hits += 1
            if q.get("score") is not None:
                scores.append(float(q["score"]))

        v, ex, an = eval_netcoffee(group_name, r)
        if v:
            nc_valid += 1
            if ex:
                nc_exact += 1
            if an:
                nc_any += 1

        v, raw_h, m_ex, m_an = eval_proxycheck(group_name, r)
        if v:
            pc_valid += 1
            if raw_h:
                pc_raw += 1
            if m_ex:
                pc_mapped_exact += 1
            if m_an:
                pc_mapped_any += 1

        v, ex, an = eval_scamalytics(group_name, r)
        if v:
            sc_valid += 1
            if ex:
                sc_exact += 1
            if an:
                sc_any += 1

        v, hit = eval_ipapi_com(r)
        if v:
            ia_valid += 1
            if hit:
                ia_hit += 1

    scores.sort()
    median_score = scores[len(scores) // 2] if scores else None

    return {
        "group": group_name,
        "sample_count": total,
        "ipqc": {
            "valid": ipqc_valid,
            "exact_match": exact_hits,
            "any_anon": any_anon_hits,
            "low_score": low_score_hits,
            "non_scored_hints": hint_hits,
            "median_score": median_score,
            "exact_str": format_ratio(exact_hits, ipqc_valid, total),
            "any_anon_str": format_ratio(any_anon_hits, ipqc_valid, total),
            "low_score_str": format_ratio(low_score_hits, ipqc_valid, total),
        },
        "external": {
            "netcoffee": {
                "valid": nc_valid,
                "exact_match": nc_exact,
                "any_anon": nc_any,
                "exact_str": format_ratio(nc_exact, nc_valid, total),
                "any_anon_str": format_ratio(nc_any, nc_valid, total),
            },
            "proxycheck_raw": {
                "valid": pc_valid,
                "hits": pc_raw,
                "str": format_ratio(pc_raw, pc_valid, total),
            },
            "proxycheck_mapped": {
                "valid": pc_valid,
                "exact_match": pc_mapped_exact,
                "any_anon": pc_mapped_any,
                "exact_str": format_ratio(pc_mapped_exact, pc_valid, total),
                "any_anon_str": format_ratio(pc_mapped_any, pc_valid, total),
            },
            "scamalytics_ref": {
                "valid": sc_valid,
                "exact_match": sc_exact,
                "any_anon": sc_any,
                "exact_str": format_ratio(sc_exact, sc_valid, total),
                "any_anon_str": format_ratio(sc_any, sc_valid, total),
            },
            "ip_api_ref": {
                "valid": ia_valid,
                "hits": ia_hit,
                "str": format_ratio(ia_hit, ia_valid, total),
            },
        },
    }


def split_resproxy_subgroups(rows: List[Dict[str, Any]]) -> Dict[str, List[Dict[str, Any]]]:
    repeat_rows: List[Dict[str, Any]] = []
    first_seen_rows: List[Dict[str, Any]] = []
    residential_rows: List[Dict[str, Any]] = []

    for r in rows:
        is_repeat = r.get("is_repeat")
        if is_repeat is None and r.get("seen_in_prev_days") is not None:
            is_repeat = bool(r.get("seen_in_prev_days"))
        if is_repeat is None and r.get("first_seen") is not None:
            is_repeat = not bool(r.get("first_seen"))

        if is_repeat is True:
            repeat_rows.append(r)
        elif is_repeat is False:
            first_seen_rows.append(r)

        is_res = r.get("is_residential")
        if is_res is None:
            if str(r.get("subset") or "").lower() == "residential":
                is_res = True
            else:
                q_type = (r.get("ipqc") or {}).get("type")
                is_res = q_type in ("residential", "isp_unverified", "mobile")
        if is_res:
            residential_rows.append(r)

    return {
        "resproxy_next_day:repeat": repeat_rows,
        "resproxy_next_day:first_seen": first_seen_rows,
        "resproxy_next_day:residential": residential_rows,
    }


def check_vpn_holdout_leakage(
    rows: List[Dict[str, Any]],
    known_vpn_ips: Optional[Set[str]] = None,
    known_vpn_providers: Optional[Set[str]] = None,
) -> Dict[str, Any]:
    """
    校验留出法 VPN 样本是否与 X4BNet、人工名单或公开自有库发生重叠（Plan B §4）。
    """
    known_ips = {ip.strip().lower() for ip in (known_vpn_ips or set()) if ip}
    known_providers = {p.strip().lower() for p in (known_vpn_providers or set()) if p}
    contaminated: List[Dict[str, Any]] = []
    clean_rows: List[Dict[str, Any]] = []

    for r in rows:
        reasons: List[str] = []
        ip = str(r.get("ip") or "").strip().lower()
        provider = str(r.get("vendor") or r.get("provider") or "").strip().lower()
        q = r.get("ipqc") or {}

        if ip in known_ips:
            reasons.append("ip_in_known_vpn_list")
        if provider and provider in known_providers:
            reasons.append(f"vendor_in_known_vpn_list:{provider}")
        if r.get("in_x4bnet"):
            reasons.append("flagged_in_x4bnet")
        if r.get("in_curated"):
            reasons.append("flagged_in_curated")
        if str(q.get("offVpnProvider") or "").strip().lower() == "x4bnet vpn":
            reasons.append("offline_hit_x4bnet_vpn")

        if reasons:
            contaminated.append(
                {
                    "ip": r.get("ip"),
                    "vendor": r.get("vendor") or r.get("provider") or r.get("label"),
                    "reasons": reasons,
                }
            )
        else:
            clean_rows.append(r)

    return {
        "total": len(rows),
        "clean_count": len(clean_rows),
        "contaminated_count": len(contaminated),
        "contaminated": contaminated,
        "clean_rows": clean_rows,
    }


def audit_control_group(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    核对对照组样本实际 ASN 与子组（same_isp / clean_dc），并输出“N 个里误报 M 个”（绝不宣称误报率为 0%）。
    """
    asn_mismatches: List[Dict[str, Any]] = []
    subgroups: Dict[str, List[Dict[str, Any]]] = collections.defaultdict(list)
    false_positives: List[Dict[str, Any]] = []

    for r in rows:
        q = r.get("ipqc") or {}
        sub = str(r.get("subgroup") or ("clean_dc" if r.get("group") == "control_clean_dc" else "same_isp"))
        subgroups[sub].append(r)

        expected_asn = r.get("expected_asn")
        actual_asn = q.get("asn")
        if expected_asn is not None and actual_asn is not None and int(expected_asn) != int(actual_asn):
            asn_mismatches.append(
                {
                    "ip": r.get("ip"),
                    "label": r.get("label"),
                    "expected_asn": int(expected_asn),
                    "actual_asn": int(actual_asn),
                    "actual_org": q.get("asnOrg"),
                }
            )

        if ipqc_any_anon(q):
            false_positives.append(
                {
                    "ip": r.get("ip"),
                    "subgroup": sub,
                    "label": r.get("label"),
                    "score": q.get("score"),
                    "type": q.get("type"),
                }
            )

    total = len(rows)
    fp_cnt = len(false_positives)
    return {
        "total": total,
        "false_positive_count": fp_cnt,
        "summary_text": f"{total} 个里误报 {fp_cnt} 个（不宣称误报率为 0）",
        "asn_mismatches": asn_mismatches,
        "false_positives": false_positives,
        "subgroup_counts": {k: len(v) for k, v in subgroups.items()},
    }


def evaluate_netcoffee_benchmark(
    group_metrics: Dict[str, Dict[str, Any]],
    prev_history: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    与 net.coffee 并排对标判断各组是否达到及格线（Plan B §4）。
    - 检测类分组：ipqc 命中率 >= net.coffee 有效命中率即及格；
    - 对照组：ipqc 误报数 <= net.coffee 误报数即及格；
    - Scamalytics 与 ip-api 仅作参考，不参与及格线判定。
    """
    comparisons: List[Dict[str, Any]] = []
    advisories: List[str] = []

    for gname, metric_key in BENCHMARK_GROUP_METRIC.items():
        gm = group_metrics.get(gname)
        if not gm or gm["sample_count"] == 0:
            continue
        ipqc_m = gm["ipqc"]
        nc_m = gm["external"]["netcoffee"]

        if metric_key == "false_positive":
            our_hits = ipqc_m["any_anon"]
            our_denom = ipqc_m["valid"]
            nc_hits = nc_m["any_anon"]
            nc_denom = nc_m["valid"]
            our_rate = (our_hits / our_denom) if our_denom > 0 else None
            nc_rate = (nc_hits / nc_denom) if nc_denom > 0 else None
            passed = (
                None
                if (our_rate is None or nc_rate is None)
                else (our_rate <= nc_rate)
            )
            status = "no_baseline" if passed is None else ("pass" if passed else "lagging")
        else:
            our_hits = ipqc_m[metric_key]
            our_denom = ipqc_m["valid"]
            nc_hits = nc_m[metric_key]
            nc_denom = nc_m["valid"]
            our_rate = (our_hits / our_denom) if our_denom > 0 else None
            nc_rate = (nc_hits / nc_denom) if nc_denom > 0 else None
            passed = (
                None
                if (our_rate is None or nc_rate is None)
                else (our_rate >= nc_rate)
            )
            status = "no_baseline" if passed is None else ("pass" if passed else "lagging")

        comparisons.append(
            {
                "group": gname,
                "metric": metric_key,
                "ipqc_str": format_ratio(our_hits, our_denom, gm["sample_count"]),
                "ipqc_rate": round(our_rate, 4) if our_rate is not None else None,
                "netcoffee_str": format_ratio(nc_hits, nc_denom, gm["sample_count"]),
                "netcoffee_rate": round(nc_rate, 4) if nc_rate is not None else None,
                "scamalytics_ref": gm["external"]["scamalytics_ref"]["any_anon_str"],
                "ip_api_ref": gm["external"]["ip_api_ref"]["str"],
                "passed": passed,
                "status": status,
            }
        )

        # D6 规则：ISP / 机房代理组落后于 net.coffee -> 提示评估联系 ip-api Pro
        if gname == "isp_dc_proxy" and passed is False:
            advisories.append(
                "[D6 提示] isp_dc_proxy 组（任一匿名口径）落后于 net.coffee，建议按 D6 启动评估是否联系 ip-api Pro。"
            )

        # 3.2 重启条件：次日住宅代理首次出现 IP 连续 2 个月落后于 net.coffee
        if gname == "resproxy_next_day:first_seen" and passed is False:
            prev_lag_months = int((prev_history or {}).get("resproxy_first_seen_lag_months", 0))
            if prev_lag_months >= 1:
                advisories.append(
                    "[3.2 重启触发] 次日住宅代理（首次出现 IP）已连续 2 个月落后于 net.coffee，满足 3.2 重新考虑代理出口采集的条件。"
                )
            else:
                advisories.append(
                    "[3.2 观察] 本月次日住宅代理（首次出现 IP）落后于 net.coffee（第 1 个月），若下月继续落后将触发 3.2 复议。"
                )

    evaluated = [c for c in comparisons if c["passed"] is not None]
    overall_passed = all(c["passed"] for c in evaluated) if evaluated else None
    return {
        "overall_passed": overall_passed,
        "comparisons": comparisons,
        "advisories": advisories,
    }


def compare_proxycheck_modes(
    rows: List[Dict[str, Any]],
    prev_history: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    proxycheck 开/关对比（Plan B §4）：
    统计多判对、多任一匿名、多误伤、多查不到，并按名单外 VPN 增量 < 10% 规则给出降级提示。
    """
    by_group: Dict[str, List[Dict[str, Any]]] = collections.defaultdict(list)
    for r in rows:
        if "ipqc_off" in r and "ipqc_on" in r:
            by_group[canonical_group(r.get("group"))].append(r)

    per_group: Dict[str, Dict[str, Any]] = {}
    total_extra_exact = 0
    total_extra_any = 0
    total_extra_fp = 0
    total_extra_unavail = 0

    for g, rs in by_group.items():
        n = len(rs)
        exact_off = sum(1 for r in rs if ipqc_exact_match(g, r.get("ipqc_off")))
        exact_on = sum(1 for r in rs if ipqc_exact_match(g, r.get("ipqc_on")))
        any_off = sum(1 for r in rs if ipqc_any_anon(r.get("ipqc_off")))
        any_on = sum(1 for r in rs if ipqc_any_anon(r.get("ipqc_on")))
        unavail_off = sum(1 for r in rs if ipqc_has_unavailable(r.get("ipqc_off")))
        unavail_on = sum(1 for r in rs if ipqc_has_unavailable(r.get("ipqc_on")))

        extra_exact = exact_on - exact_off
        extra_any = any_on - any_off
        extra_unavail = unavail_on - unavail_off
        extra_fp = (any_on - any_off) if g == "control" else 0

        if g != "control":
            total_extra_exact += extra_exact
            total_extra_any += extra_any
        else:
            total_extra_fp += extra_fp
        total_extra_unavail += extra_unavail

        per_group[g] = {
            "sample_count": n,
            "exact_off": exact_off,
            "exact_on": exact_on,
            "extra_exact_hits": extra_exact,
            "any_anon_off": any_off,
            "any_anon_on": any_on,
            "extra_any_anon_hits": extra_any,
            "extra_false_positives": extra_fp,
            "unavailable_off": unavail_off,
            "unavailable_on": unavail_on,
            "extra_unavailable": extra_unavail,
            "incremental_exact_rate": round(extra_exact / n, 4) if n > 0 else 0.0,
        }

    # 名单外 VPN 增量 < 10% 降级规则（方案 §4）
    vpn_cmp = per_group.get("vpn_holdout")
    downgrade_hint: Dict[str, Any] = {
        "evaluated": False,
        "vpn_holdout_incremental_rate": None,
        "below_10pct_this_month": False,
        "action": "insufficient_data",
        "message": "缺少 vpn_holdout 组的 proxycheck 开/关对比数据。",
    }
    if vpn_cmp and vpn_cmp["sample_count"] > 0:
        inc_rate = vpn_cmp["extra_exact_hits"] / vpn_cmp["sample_count"]
        below = inc_rate < 0.10
        prev_below = int((prev_history or {}).get("proxycheck_vpn_inc_below_10pct_months", 0))
        if below and prev_below >= 1:
            action = "downgrade_to_fallback_only"
            msg = (
                f"名单外 VPN 增量 {inc_rate * 100:.1f}% < 10%，且已连续 {prev_below + 1} 个月低于 10%；"
                "按方案第 4 节建议将 proxycheck 降级为“仅在自有库未命中时才调”。"
            )
        elif below:
            action = "watch_first_month"
            msg = (
                f"本月名单外 VPN 增量 {inc_rate * 100:.1f}% < 10%（第 1 个月）；"
                "若下月继续低于 10%，则触发 proxycheck 降级。"
            )
        else:
            action = "keep_active"
            msg = f"名单外 VPN 增量 {inc_rate * 100:.1f}% >= 10%，继续保持当前 proxycheck 策略。"
        downgrade_hint = {
            "evaluated": True,
            "vpn_holdout_incremental_rate": round(inc_rate, 4),
            "below_10pct_this_month": below,
            "consecutive_months_below_10pct": (prev_below + 1) if below else 0,
            "action": action,
            "message": msg,
        }

    return {
        "per_group": per_group,
        "summary": {
            "extra_exact_hits": total_extra_exact,
            "extra_any_anon_hits": total_extra_any,
            "extra_false_positives": total_extra_fp,
            "extra_unavailable": total_extra_unavail,
        },
        "downgrade_hint": downgrade_hint,
    }


def analyze_evaluation(
    rows: List[Dict[str, Any]],
    meta: Optional[Dict[str, Any]] = None,
    compare_proxycheck: bool = False,
    known_vpn_ips: Optional[Set[str]] = None,
    known_vpn_providers: Optional[Set[str]] = None,
    prev_history: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    grouped: Dict[str, List[Dict[str, Any]]] = collections.defaultdict(list)
    for r in rows:
        grouped[canonical_group(r.get("group"))].append(r)

    group_metrics: Dict[str, Dict[str, Any]] = {}
    for g in CANONICAL_GROUPS:
        rs = grouped.get(g) or []
        if not rs:
            continue
        group_metrics[g] = compute_group_metrics(g, rs)
        if g == "resproxy_next_day":
            for sub_name, sub_rows in split_resproxy_subgroups(rs).items():
                if sub_rows:
                    group_metrics[sub_name] = compute_group_metrics(sub_name, sub_rows)
        if g == "control":
            same_isp = [
                r for r in rs if str(r.get("subgroup") or "same_isp") == "same_isp"
            ]
            clean_dc = [
                r for r in rs if str(r.get("subgroup") or "") == "clean_dc" or r.get("group") == "control_clean_dc"
            ]
            if same_isp and clean_dc:
                group_metrics["control:same_isp"] = compute_group_metrics("control:same_isp", same_isp)
                group_metrics["control:clean_dc"] = compute_group_metrics("control:clean_dc", clean_dc)

    # 额外未在 CANONICAL_GROUPS 里的自定义组也纳入统计
    for g, rs in grouped.items():
        if g not in CANONICAL_GROUPS and rs:
            group_metrics[g] = compute_group_metrics(g, rs)

    vpn_holdout_audit = check_vpn_holdout_leakage(
        grouped.get("vpn_holdout") or [],
        known_vpn_ips=known_vpn_ips,
        known_vpn_providers=known_vpn_providers,
    )
    control_audit = audit_control_group(grouped.get("control") or [])
    benchmark = evaluate_netcoffee_benchmark(group_metrics, prev_history=prev_history)

    has_pc_pair = any("ipqc_off" in r and "ipqc_on" in r for r in rows)
    pc_compare = (
        compare_proxycheck_modes(rows, prev_history=prev_history)
        if (compare_proxycheck or has_pc_pair)
        else None
    )

    spotcheck_rows = grouped.get("competitor_spotcheck") or []
    spotcheck_summary = {
        "sample_count": len(spotcheck_rows),
        "note": "仅作内部参考，不进入及格线判定，严禁回写自有库或人工名单（Plan B §3.0）。",
        "items": [
            {
                "ip": r.get("ip"),
                "label": r.get("label"),
                "ippure": r.get("ippure"),
                "ipok": r.get("ipok"),
            }
            for r in spotcheck_rows
        ],
    }

    return {
        "meta": meta or {},
        "total_samples": len(rows),
        "group_metrics": group_metrics,
        "vpn_holdout_audit": {
            "total": vpn_holdout_audit["total"],
            "clean_count": vpn_holdout_audit["clean_count"],
            "contaminated_count": vpn_holdout_audit["contaminated_count"],
            "contaminated": vpn_holdout_audit["contaminated"],
        },
        "control_audit": control_audit,
        "netcoffee_benchmark": benchmark,
        "proxycheck_comparison": pc_compare,
        "competitor_spotcheck": spotcheck_summary,
    }


def render_markdown_report(report: Dict[str, Any]) -> str:
    meta = report.get("meta") or {}
    lines: List[str] = []
    lines.append("# IPQC 月度评估报告")
    lines.append("")
    if meta:
        lines.append(
            f"- 批次：`{meta.get('batch_id', 'n/a')}` ｜ 数据集快照：`{meta.get('snapshot_id', 'n/a')}` ｜ 代码版本：`{meta.get('code_version', 'n/a')}` ｜ 观测时间：`{meta.get('observed_at', 'n/a')}`"
        )
    lines.append(f"- 总样本数：**{report['total_samples']}**")
    lines.append("")

    # 1. 三种口径分组汇总
    lines.append("## 1. 各组三种口径统计（判对 / 任一匿名 / 低分）")
    lines.append("")
    lines.append("所有来源均按 `命中数 / 有效响应数 / 样本数` 报告；提示信号（avastel 1d / proxyHint）单独列示、不混入计分口径。")
    lines.append("")
    lines.append(
        "| 组别 | 样本数 | ipqc 判对 | ipqc 任一匿名 | ipqc 低分 | 仅提示(非计分) | net.coffee(及格线) | proxycheck(原始→2.1映射) | Scamalytics(仅参考) | ip-api(仅参考) |"
    )
    lines.append("|---|---:|---|---|---|---|---|---|---|---|")
    for gname, gm in report["group_metrics"].items():
        q = gm["ipqc"]
        ext = gm["external"]
        nc_cell = (
            ext["netcoffee"]["any_anon_str"]
            if gname.startswith(("isp_dc_proxy", "control"))
            else ext["netcoffee"]["exact_str"]
        )
        pc_cell = f"{ext['proxycheck_raw']['str']} → {ext['proxycheck_mapped']['any_anon_str']}"
        lines.append(
            f"| `{gname}` | {gm['sample_count']} | {q['exact_str']} | {q['any_anon_str']} | "
            f"{q['low_score_str']} | {q['non_scored_hints']} | {nc_cell} | {pc_cell} | "
            f"{ext['scamalytics_ref']['any_anon_str']} | {ext['ip_api_ref']['str']} |"
        )
    lines.append("")

    # 2. net.coffee 及格线并排对标
    bm = report["netcoffee_benchmark"]
    lines.append("## 2. 与 net.coffee 并排对标（及格线）")
    lines.append("")
    overall_label = (
        "达标（各评估组均 >= net.coffee）"
        if bm["overall_passed"] is True
        else ("未完全达标（存在落后分组）" if bm["overall_passed"] is False else "无有效基线")
    )
    lines.append(f"- 总体判定：**{overall_label}**（Scamalytics 与 ip-api 仅列参考，不作为及格线）")
    lines.append("")
    lines.append("| 组别 | 对比口径 | ipqc | net.coffee | 判定 | Scamalytics(参考) | ip-api(参考) |")
    lines.append("|---|---|---|---|---|---|---|")
    for c in bm["comparisons"]:
        status_zh = {"pass": "及格", "lagging": "**落后**", "no_baseline": "无基线"}[c["status"]]
        lines.append(
            f"| `{c['group']}` | `{c['metric']}` | {c['ipqc_str']} | {c['netcoffee_str']} | "
            f"{status_zh} | {c['scamalytics_ref']} | {c['ip_api_ref']} |"
        )
    for adv in bm["advisories"]:
        lines.append(f"- {adv}")
    lines.append("")

    # 3. 留出法 VPN 与对照组核验
    vpn_audit = report["vpn_holdout_audit"]
    ctrl_audit = report["control_audit"]
    lines.append("## 3. 留出法纯净度与对照组核验")
    lines.append("")
    lines.append(
        f"- **vpn_holdout 留出校验**：总计 {vpn_audit['total']}，干净 {vpn_audit['clean_count']}，重叠污染 {vpn_audit['contaminated_count']}。"
    )
    for item in vpn_audit["contaminated"]:
        lines.append(
            f"  - ⚠️ `{item['ip']}` ({item['vendor']}) 重叠原因：{', '.join(item['reasons'])}"
        )
    lines.append(f"- **control 误报统计**：{ctrl_audit['summary_text']}。")
    if ctrl_audit["asn_mismatches"]:
        lines.append(f"- **control ASN 核对分歧**：发现 {len(ctrl_audit['asn_mismatches'])} 条与预期 ASN 不一致：")
        for m in ctrl_audit["asn_mismatches"]:
            lines.append(
                f"  - ⚠️ `{m['ip']}` ({m['label']}): 预期 AS{m['expected_asn']}，实测 AS{m['actual_asn']} ({m['actual_org']})"
            )
    lines.append("")

    # 4. proxycheck 开/关对比
    pc_cmp = report.get("proxycheck_comparison")
    if pc_cmp:
        s = pc_cmp["summary"]
        dh = pc_cmp["downgrade_hint"]
        lines.append("## 4. proxycheck 开/关对比（--compare-proxycheck）")
        lines.append("")
        lines.append(
            f"- 汇总增量：多判对 **{s['extra_exact_hits']:+d}** ｜ 多任一匿名 **{s['extra_any_anon_hits']:+d}** ｜ "
            f"对照组多误伤 **{s['extra_false_positives']:+d}** ｜ 多查不到 **{s['extra_unavailable']:+d}**"
        )
        lines.append(f"- **降级判定提示**：{dh['message']}")
        lines.append("")
        lines.append("| 组别 | 样本数 | 判对(关→开) | 多判对 | 任一匿名(关→开) | 多误伤 | 不可用(关→开) | 多查不到 |")
        lines.append("|---|---:|---|---:|---|---:|---|---:|")
        for g, item in pc_cmp["per_group"].items():
            lines.append(
                f"| `{g}` | {item['sample_count']} | {item['exact_off']}→{item['exact_on']} | "
                f"{item['extra_exact_hits']:+d} | {item['any_anon_off']}→{item['any_anon_on']} | "
                f"{item['extra_false_positives']:+d} | {item['unavailable_off']}→{item['unavailable_on']} | "
                f"{item['extra_unavailable']:+d} |"
            )
        lines.append("")

    # 5. 竞品抽查（仅内部参考）
    sc_spot = report["competitor_spotcheck"]
    if sc_spot["sample_count"] > 0:
        lines.append("## 5. 竞品抽查（仅内部参考）")
        lines.append("")
        lines.append(f"- 样本数：{sc_spot['sample_count']}。{sc_spot['note']}")
        lines.append("")

    return "\n".join(lines)


def load_known_vpn_sets(path: Optional[str]) -> Tuple[Set[str], Set[str]]:
    ips: Set[str] = set()
    providers: Set[str] = set()
    if not path or not os.path.exists(path):
        return ips, providers
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if isinstance(data, dict):
        for entry in data.get("vpnEntries") or []:
            if isinstance(entry, dict):
                if entry.get("target"):
                    ips.add(str(entry["target"]).strip().lower())
                if entry.get("provider"):
                    providers.add(str(entry["provider"]).strip().lower())
        for ip in data.get("ips") or []:
            ips.add(str(ip).strip().lower())
        for p in data.get("providers") or []:
            providers.add(str(p).strip().lower())
    return ips, providers


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="IPQC 月度评估分析脚本（6 组样本、三种口径、net.coffee 及格线、proxycheck 开/关对比）"
    )
    p.add_argument("inputs", nargs="+", help="judge.py 产出的结果 JSON 文件（支持多个合并）")
    p.add_argument(
        "--compare-proxycheck",
        action="store_true",
        help="输出 proxycheck 开/关对比与 <10%% 降级判定提示",
    )
    p.add_argument(
        "--known-vpn-json",
        default=None,
        help="已知公开 VPN 列表 JSON（如 data/own-library-public.json），用于校验 vpn_holdout 是否重叠污染",
    )
    p.add_argument(
        "--prev-history",
        default=None,
        help="历史月度趋势 JSON（用于连续 2 个月触发判定）",
    )
    p.add_argument("--json-out", default=None, help="结构化评估汇总输出 JSON 路径")
    p.add_argument("--md-out", default=None, help="Markdown 报告输出路径")
    return p


def main(argv: Optional[List[str]] = None) -> int:
    args = build_arg_parser().parse_args(argv)
    all_rows: List[Dict[str, Any]] = []
    merged_meta: Dict[str, Any] = {}
    for path in args.inputs:
        meta, rows = load_results_file(path)
        if meta and not merged_meta:
            merged_meta = meta
        all_rows.extend(rows)

    known_ips, known_providers = load_known_vpn_sets(args.known_vpn_json)
    prev_history = None
    if args.prev_history and os.path.exists(args.prev_history):
        with open(args.prev_history, "r", encoding="utf-8") as fh:
            prev_history = json.load(fh)

    report = analyze_evaluation(
        rows=all_rows,
        meta=merged_meta,
        compare_proxycheck=args.compare_proxycheck,
        known_vpn_ips=known_ips,
        known_vpn_providers=known_providers,
        prev_history=prev_history,
    )
    md = render_markdown_report(report)
    print(md)

    if args.json_out:
        os.makedirs(os.path.dirname(os.path.abspath(args.json_out)), exist_ok=True)
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)
    if args.md_out:
        os.makedirs(os.path.dirname(os.path.abspath(args.md_out)), exist_ok=True)
        with open(args.md_out, "w", encoding="utf-8") as fh:
            fh.write(md + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
