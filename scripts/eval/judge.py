#!/usr/bin/env python3
"""
IPQC 月度评估采集脚本（Plan B 第 4 节 / 批次 4）。

相对原 `docs/research/.../judge.py` 的关键升级：
1. 修复复用过期缓存的 Bug：原始响应缓存严格按 `(batch_id, snapshot_id, source, ip)`
   分目录并携带 `code_version`、`observed_at`、`expires_at` 元数据，绝不复用上月响应评价本月版本。
2. 遵循 3.0 隔离规则：绝不调用 ipapi.is；外部商业源缓存 TTL 上限强制 <= 72 小时，默认落盘到 `.cache/eval`
   （已 gitignore，与 `data/` 完全分离）。
3. 支持 `--compare-proxycheck`（关闭 / 开启 proxycheck 对比模式）以量化多判对、多误伤与多查不到。

用法：
  python3 scripts/eval/judge.py \
    --samples samples.json \
    --batch-id 2026-12 \
    --snapshot-id 2026-12-10 \
    --code-version $(git rev-parse --short HEAD) \
    --out .cache/eval/results-2026-12.json
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0 Safari/537.36"
)

# Plan B §2.5 / §3.0：商业外部源缓存最长 72 小时，绝不长期复用
MAX_EXTERNAL_CACHE_TTL_HOURS = 72.0

# 3.0 硬规则：禁止调用的外部商业源
FORBIDDEN_EVAL_SOURCES = {"ipapi_is", "ipapi.is", "ipapiis"}

# 需要绑定 code_version 的本站目标源（代码版本变化时绝不复用旧响应）
CODE_VERSION_BOUND_SOURCES = {
    "ipqc",
    "ipqc_offline",
    "ipqc_pc_off",
    "ipqc_pc_on",
}

EXTERNAL_COMMERCIAL_SOURCES = {
    "proxycheck",
    "ipapi_com",
    "scamalytics",
    "netcoffee",
}


def utc_now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def format_iso_utc(ts: dt.datetime) -> str:
    return ts.astimezone(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def parse_iso_utc(raw: str) -> Optional[dt.datetime]:
    if not raw or not isinstance(raw, str):
        return None
    s = raw.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except ValueError:
        return None


def safe_segment(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(value or "").strip())
    return cleaned.strip("._") or "unknown"


def safe_ip_name(ip: str) -> str:
    return safe_segment(ip.replace(":", "_"))


def detect_git_code_version(cwd: Optional[str] = None) -> str:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=cwd or os.getcwd(),
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        if out:
            return out
    except Exception:
        pass
    return "unknown"


class BatchIsolatedCache:
    """
    严格按 `(batch_id, snapshot_id, source, ip)` 隔离的磁盘缓存。
    - 每条缓存带 `batch_id`、`snapshot_id`、`code_version`、`observed_at`、`expires_at`；
    - 绝不跨批次或跨快照复用旧文件；
    - 本站源额外校验 `code_version`；
    - 外部源强制 TTL <= 72 小时；过期自动失效重查。
    """

    def __init__(
        self,
        cache_dir: str,
        batch_id: str,
        snapshot_id: str,
        code_version: str,
        default_ttl_hours: float = 24.0,
    ) -> None:
        if not batch_id or not str(batch_id).strip():
            raise ValueError("batch_id is required for cache isolation")
        if not snapshot_id or not str(snapshot_id).strip():
            raise ValueError("snapshot_id is required for cache isolation")
        if not code_version or not str(code_version).strip():
            raise ValueError("code_version is required for cache isolation")

        self.cache_dir = cache_dir
        self.batch_id = str(batch_id).strip()
        self.snapshot_id = str(snapshot_id).strip()
        self.code_version = str(code_version).strip()
        self.default_ttl_hours = float(default_ttl_hours)

    def entry_path(self, source: str, ip: str) -> str:
        if source.lower() in FORBIDDEN_EVAL_SOURCES:
            raise ValueError(f"3.0 isolation violation: forbidden eval source '{source}'")
        return os.path.join(
            self.cache_dir,
            safe_segment(self.batch_id),
            safe_segment(self.snapshot_id),
            safe_segment(source),
            f"{safe_ip_name(ip)}.json",
        )

    def effective_ttl_hours(self, source: str, ttl_hours: Optional[float] = None) -> float:
        hours = self.default_ttl_hours if ttl_hours is None else float(ttl_hours)
        if hours <= 0:
            return 0.0
        if source in EXTERNAL_COMMERCIAL_SOURCES:
            return min(hours, MAX_EXTERNAL_CACHE_TTL_HOURS)
        return hours

    def get(
        self,
        source: str,
        ip: str,
        now: Optional[dt.datetime] = None,
    ) -> Optional[Dict[str, Any]]:
        path = self.entry_path(source, ip)
        if not os.path.exists(path):
            return None
        try:
            with open(path, "r", encoding="utf-8") as fh:
                env = json.load(fh)
        except Exception:
            return None

        if not isinstance(env, dict):
            return None
        if env.get("batch_id") != self.batch_id:
            return None
        if env.get("snapshot_id") != self.snapshot_id:
            return None
        if env.get("source") != source or env.get("ip") != ip:
            return None
        if source in CODE_VERSION_BOUND_SOURCES and env.get("code_version") != self.code_version:
            return None

        expires_at = parse_iso_utc(str(env.get("expires_at") or ""))
        if expires_at is None:
            return None
        cur = now or utc_now()
        if cur >= expires_at:
            return None
        return env

    def put(
        self,
        source: str,
        ip: str,
        status: int,
        body: str,
        content_type: str = "json",
        now: Optional[dt.datetime] = None,
        ttl_hours: Optional[float] = None,
    ) -> Dict[str, Any]:
        cur = now or utc_now()
        eff_hours = self.effective_ttl_hours(source, ttl_hours)
        expires_at = cur + dt.timedelta(hours=eff_hours)
        env = {
            "batch_id": self.batch_id,
            "snapshot_id": self.snapshot_id,
            "code_version": self.code_version,
            "source": source,
            "ip": ip,
            "observed_at": format_iso_utc(cur),
            "expires_at": format_iso_utc(expires_at),
            "status": status,
            "content_type": content_type,
            "body": body,
        }
        path = self.entry_path(source, ip)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.tmp.{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(env, fh, ensure_ascii=False)
        os.replace(tmp, path)
        return env

    def get_or_fetch(
        self,
        source: str,
        ip: str,
        fetch_fn: Callable[[], Tuple[int, str]],
        content_type: str = "json",
        now: Optional[dt.datetime] = None,
        ttl_hours: Optional[float] = None,
        bypass_cache: bool = False,
    ) -> Tuple[Optional[str], Dict[str, Any]]:
        if not bypass_cache:
            hit = self.get(source, ip, now=now)
            if hit is not None:
                return hit.get("body"), {
                    "cached": True,
                    "observed_at": hit.get("observed_at"),
                    "expires_at": hit.get("expires_at"),
                    "status": hit.get("status"),
                }

        status, body = fetch_fn()
        cur = now or utc_now()
        if status == 200:
            env = self.put(
                source=source,
                ip=ip,
                status=status,
                body=body,
                content_type=content_type,
                now=cur,
                ttl_hours=ttl_hours,
            )
            return body, {
                "cached": False,
                "observed_at": env["observed_at"],
                "expires_at": env["expires_at"],
                "status": status,
            }
        return None, {
            "cached": False,
            "observed_at": format_iso_utc(cur),
            "expires_at": None,
            "status": status,
            "error": body[:200] if body else f"http_{status}",
        }


def http_get(
    url: str,
    headers: Optional[Dict[str, str]] = None,
    timeout: int = 30,
    data: Optional[bytes] = None,
) -> Tuple[int, str]:
    req = urllib.request.Request(
        url, data=data, headers={"User-Agent": UA, **(headers or {})}
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        return e.code, body
    except Exception as e:
        return 0, str(e)


def append_query_param(url: str, query_str: str) -> str:
    if not query_str:
        return url
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}{query_str.lstrip('?&')}"


def parse_ipqc_payload(raw_json: Optional[str], offline_json: Optional[str] = None) -> Dict[str, Any]:
    if not raw_json:
        return {"err": "fetch"}
    try:
        d = json.loads(raw_json)
    except Exception as exc:
        return {"err": f"invalid_json:{exc}"}

    f = d.get("flags") or {}
    ec = d.get("externalConsensus") or {}
    sources = ec.get("sources") or []
    unavailable_sources = [
        {
            "id": s.get("id"),
            "reason": s.get("unavailableReason") or "unavailable",
        }
        for s in sources
        if s.get("status") == "unavailable"
    ]
    out: Dict[str, Any] = {
        "score": (d.get("score") or {}).get("value"),
        "grade": (d.get("score") or {}).get("label"),
        "type": d.get("ipType"),
        "typeLabel": d.get("ipTypeLabel"),
        "typeReason": d.get("ipTypeReasonCode"),
        "vpn": bool(f.get("isVpn")),
        "proxy": bool(f.get("isProxy")),
        "resProxy": bool(f.get("isResidentialProxy")),
        "botProxy": bool(f.get("isBotProxy")),
        "dc": bool(f.get("isDatacenter")),
        "tor": bool(f.get("isTor")),
        "mobile": bool(f.get("isMobile")),
        "abuser": bool(f.get("isAbuser")),
        "ipsum": f.get("ipsumHits"),
        "dnsbl": f.get("effectiveDnsblHits"),
        "vpnProvider": f.get("vpnProvider"),
        "vpnProviderSource": f.get("vpnProviderSource"),
        "vpnLabelKind": f.get("vpnLabelKind"),
        "avastel1d": f.get("avastel1d"),
        "proxyHint": f.get("proxyHint"),
        "inCuratedLeasingEntity": bool(f.get("inCuratedLeasingEntity")),
        "cloud": f.get("cloudProvider"),
        "country": ((d.get("geo") or {}).get("primary") or {}).get("countryCode"),
        "native": (d.get("nativeCheck") or {}).get("status"),
        "asn": (d.get("asn") or {}).get("asn"),
        "asnOrg": (d.get("asn") or {}).get("org"),
        "cache": d.get("cacheStatus"),
        "degraded": bool((d.get("dataFreshness") or {}).get("degraded")),
        "unavailableSources": unavailable_sources,
        "externalSources": [
            {
                "id": s.get("id"),
                "status": s.get("status"),
                "flags": s.get("flags"),
                "unavailableReason": s.get("unavailableReason"),
                "proxyHintType": s.get("proxyHintType"),
                "vpnService": s.get("vpnService"),
            }
            for s in sources
        ],
        "anonymousOverall": (d.get("anonymousNetwork") or {}).get("overallState"),
        "deductions": [
            (b.get("id"), b.get("delta")) for b in (d.get("score") or {}).get("breakdown", [])
        ],
    }
    if offline_json:
        try:
            d2 = json.loads(offline_json)
            f2 = d2.get("flags") or {}
            out["offScore"] = (d2.get("score") or {}).get("value")
            out["offType"] = d2.get("ipType")
            out["offVpn"] = bool(f2.get("isVpn"))
            out["offVpnProvider"] = f2.get("vpnProvider")
            out["offProxy"] = bool(f2.get("isProxy"))
            out["offTor"] = bool(f2.get("isTor"))
        except Exception:
            pass
    return out


def query_ipqc_endpoint(
    cache: BatchIsolatedCache,
    ip: str,
    base_url: str,
    cache_source: str = "ipqc",
    extra_query: str = "",
    include_offline: bool = True,
    http_fn: Callable[..., Tuple[int, str]] = http_get,
    bypass_cache: bool = False,
    poll_sleep_sec: float = 3.0,
) -> Dict[str, Any]:
    encoded_ip = urllib.parse.quote(ip)
    endpoint = append_query_param(f"{base_url.rstrip('/')}/api/ip/{encoded_ip}", extra_query)

    def fetch_stable() -> Tuple[int, str]:
        last: Tuple[int, str] = (0, "")
        for i in range(4):
            last = http_fn(endpoint, timeout=60)
            if last[0] == 200:
                try:
                    if json.loads(last[1]).get("cacheStatus") != "partial" and i > 0:
                        return last
                except Exception:
                    pass
            if i < 3 and poll_sleep_sec > 0:
                time.sleep(poll_sleep_sec)
        return last

    online_txt, meta = cache.get_or_fetch(
        cache_source, ip, fetch_stable, content_type="json", bypass_cache=bypass_cache
    )
    offline_txt = None
    if include_offline:
        offline_url = append_query_param(
            f"{base_url.rstrip('/')}/api/ip/{encoded_ip}", "offline=1"
        )
        offline_txt, _ = cache.get_or_fetch(
            "ipqc_offline",
            ip,
            lambda: http_fn(offline_url, timeout=30),
            content_type="json",
            bypass_cache=bypass_cache,
        )

    parsed = parse_ipqc_payload(online_txt, offline_txt)
    parsed["_meta"] = meta
    return parsed


def query_proxycheck(
    cache: BatchIsolatedCache,
    ip: str,
    api_key: Optional[str] = None,
    http_fn: Callable[..., Tuple[int, str]] = http_get,
    bypass_cache: bool = False,
) -> Dict[str, Any]:
    url = f"https://proxycheck.io/v2/{urllib.parse.quote(ip)}?vpn=1&asn=1&risk=1"
    if api_key:
        url += f"&key={urllib.parse.quote(api_key)}"
    txt, meta = cache.get_or_fetch(
        "proxycheck", ip, lambda: http_fn(url, timeout=30), bypass_cache=bypass_cache
    )
    if not txt:
        return {"err": meta.get("error") or "fetch"}
    try:
        d = json.loads(txt)
    except Exception:
        return {"err": "invalid_json"}
    x = d.get(ip)
    if not isinstance(x, dict):
        return {"err": d.get("message") or d.get("status") or "missing_ip"}
    return {
        "proxy": x.get("proxy"),
        "type": x.get("type"),
        "risk": x.get("risk"),
        "operator": (x.get("operator") or {}).get("name")
        if isinstance(x.get("operator"), dict)
        else None,
        "country": x.get("isocode"),
        "_meta": meta,
    }


def query_ipapi_com(
    cache: BatchIsolatedCache,
    ip: str,
    http_fn: Callable[..., Tuple[int, str]] = http_get,
    bypass_cache: bool = False,
) -> Dict[str, Any]:
    url = (
        f"http://ip-api.com/json/{urllib.parse.quote(ip)}"
        "?fields=status,message,countryCode,isp,org,as,mobile,proxy,hosting"
    )
    txt, meta = cache.get_or_fetch(
        "ipapi_com", ip, lambda: http_fn(url, timeout=30), bypass_cache=bypass_cache
    )
    if not txt:
        return {"err": meta.get("error") or "fetch"}
    try:
        d = json.loads(txt)
    except Exception:
        return {"err": "invalid_json"}
    if d.get("status") != "success":
        return {"err": d.get("message") or "failed"}
    return {
        "proxy": d.get("proxy"),
        "hosting": d.get("hosting"),
        "mobile": d.get("mobile"),
        "country": d.get("countryCode"),
        "_meta": meta,
    }


def _yesno(text: str, label: str) -> Optional[bool]:
    m = re.search(re.escape(label) + r"\s+(Yes|No)\b", text)
    return None if not m else (m.group(1) == "Yes")


def query_scamalytics(
    cache: BatchIsolatedCache,
    ip: str,
    http_fn: Callable[..., Tuple[int, str]] = http_get,
    bypass_cache: bool = False,
) -> Dict[str, Any]:
    url = f"https://scamalytics.com/ip/{urllib.parse.quote(ip)}"
    html, meta = cache.get_or_fetch(
        "scamalytics",
        ip,
        lambda: http_fn(url, timeout=30),
        content_type="html",
        bypass_cache=bypass_cache,
    )
    if not html:
        return {"err": meta.get("error") or "fetch"}
    t = re.sub(r"<script.*?</script>", "", html, flags=re.S)
    t = re.sub(r"<style.*?</style>", "", t, flags=re.S)
    t = re.sub(r"<[^>]+>", " ", t)
    t = re.sub(r"\s+", " ", t)
    m = re.search(r"Fraud Score:\s*(\d+)", t)
    risk = re.search(r'"risk":"(\w+)"', t)
    return {
        "score": int(m.group(1)) if m else None,
        "risk": risk.group(1) if risk else None,
        "dc": _yesno(t, "Datacenter Datacenter")
        if "Datacenter Datacenter" in t
        else _yesno(t, "Datacenter"),
        "vpn": _yesno(t, "Anonymizing VPN"),
        "tor": _yesno(t, "Tor Exit Node"),
        "server": _yesno(t, "Server"),
        "publicProxy": _yesno(t, "Public Proxy"),
        "webProxy": _yesno(t, "Web Proxy"),
        "resProxy": _yesno(t, "Residential Proxy"),
        "firehol": _yesno(t, "Firehol"),
        "ip2proxyLite": _yesno(t, "IP2ProxyLite"),
        "ipsum": _yesno(t, "IPsum"),
        "spamhaus": _yesno(t, "Spamhaus"),
        "_meta": meta,
    }


def query_netcoffee(
    cache: BatchIsolatedCache,
    ip: str,
    http_fn: Callable[..., Tuple[int, str]] = http_get,
    bypass_cache: bool = False,
) -> Dict[str, Any]:
    url = f"https://ip.net.coffee/api/iprisk/{urllib.parse.quote(ip)}"
    txt, meta = cache.get_or_fetch(
        "netcoffee",
        ip,
        lambda: http_fn(url, headers={"Referer": "https://ip.net.coffee/"}, timeout=30),
        bypass_cache=bypass_cache,
    )
    if not txt:
        return {"err": meta.get("error") or "fetch"}
    try:
        d = json.loads(txt)
    except Exception:
        return {"err": "invalid_json"}
    return {
        "trust": d.get("trust_score"),
        "dc": d.get("is_datacenter"),
        "vpn": d.get("is_vpn"),
        "proxy": d.get("is_proxy"),
        "tor": d.get("is_tor"),
        "abuser": d.get("is_abuser"),
        "mobile": d.get("is_mobile"),
        "res": d.get("isResidential"),
        "ctype": d.get("company_type"),
        "abuserScore": d.get("abuser_score"),
        "country": (d.get("countryCode") or "").upper() or None,
        "_meta": meta,
    }


def evaluate_samples(
    samples: List[Dict[str, Any]],
    cache: BatchIsolatedCache,
    ipqc_url: str = "https://ipqc.cc",
    compare_proxycheck: bool = False,
    ipqc_off_url: Optional[str] = None,
    ipqc_on_url: Optional[str] = None,
    proxycheck_off_query: str = "proxycheck=0",
    proxycheck_on_query: str = "proxycheck=1",
    skip_sources: Optional[set] = None,
    proxycheck_api_key: Optional[str] = None,
    sleep_sec: float = 2.0,
    bypass_cache: bool = False,
    http_fn: Callable[..., Tuple[int, str]] = http_get,
    out_path: Optional[str] = None,
    poll_sleep_sec: float = 3.0,
) -> Dict[str, Any]:
    skip = {s.strip().lower() for s in (skip_sources or set()) if s.strip()}
    for bad in FORBIDDEN_EVAL_SOURCES:
        if bad in skip:
            continue
    observed_at = format_iso_utc(utc_now())
    rows: List[Dict[str, Any]] = []

    off_base = ipqc_off_url or ipqc_url
    on_base = ipqc_on_url or ipqc_url

    for idx, sample in enumerate(samples):
        ip = str(sample["ip"]).strip()
        row = dict(sample)

        if compare_proxycheck:
            off_q = "" if ipqc_off_url else proxycheck_off_query
            on_q = "" if ipqc_on_url else proxycheck_on_query
            row["ipqc_off"] = query_ipqc_endpoint(
                cache=cache,
                ip=ip,
                base_url=off_base,
                cache_source="ipqc_pc_off",
                extra_query=off_q,
                include_offline=True,
                http_fn=http_fn,
                bypass_cache=bypass_cache,
                poll_sleep_sec=poll_sleep_sec,
            )
            row["ipqc_on"] = query_ipqc_endpoint(
                cache=cache,
                ip=ip,
                base_url=on_base,
                cache_source="ipqc_pc_on",
                extra_query=on_q,
                include_offline=False,
                http_fn=http_fn,
                bypass_cache=bypass_cache,
                poll_sleep_sec=poll_sleep_sec,
            )
            # 默认主视图指向开启态，便于兼容常规统计
            row["ipqc"] = row["ipqc_on"]
        else:
            row["ipqc"] = query_ipqc_endpoint(
                cache=cache,
                ip=ip,
                base_url=ipqc_url,
                cache_source="ipqc",
                include_offline=True,
                http_fn=http_fn,
                bypass_cache=bypass_cache,
                poll_sleep_sec=poll_sleep_sec,
            )

        if "proxycheck" not in skip:
            row["proxycheck"] = query_proxycheck(
                cache=cache,
                ip=ip,
                api_key=proxycheck_api_key,
                http_fn=http_fn,
                bypass_cache=bypass_cache,
            )
        if "ipapi_com" not in skip and "ip-api" not in skip:
            row["ipapi_com"] = query_ipapi_com(
                cache=cache, ip=ip, http_fn=http_fn, bypass_cache=bypass_cache
            )
        if "scamalytics" not in skip:
            row["scamalytics"] = query_scamalytics(
                cache=cache, ip=ip, http_fn=http_fn, bypass_cache=bypass_cache
            )
        if "netcoffee" not in skip:
            row["netcoffee"] = query_netcoffee(
                cache=cache, ip=ip, http_fn=http_fn, bypass_cache=bypass_cache
            )

        rows.append(row)
        payload = {
            "meta": {
                "batch_id": cache.batch_id,
                "snapshot_id": cache.snapshot_id,
                "code_version": cache.code_version,
                "observed_at": observed_at,
                "compare_proxycheck": compare_proxycheck,
                "ipqc_base_url": ipqc_url,
                "sample_count": len(rows),
            },
            "results": rows,
        }
        if out_path:
            os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
            with open(out_path, "w", encoding="utf-8") as fh:
                json.dump(payload, fh, ensure_ascii=False, indent=2)

        if sleep_sec > 0 and idx < len(samples) - 1:
            time.sleep(sleep_sec)

    return {
        "meta": {
            "batch_id": cache.batch_id,
            "snapshot_id": cache.snapshot_id,
            "code_version": cache.code_version,
            "observed_at": observed_at,
            "compare_proxycheck": compare_proxycheck,
            "ipqc_base_url": ipqc_url,
            "sample_count": len(rows),
        },
        "results": rows,
    }


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="IPQC 月度评估采集脚本（按批次/快照/代码版本/过期时间严格隔离缓存）"
    )
    p.add_argument("--samples", required=True, help="样本 JSON 文件路径")
    p.add_argument("--batch-id", required=True, help="评估批次号（如 2026-12，绝不跨月复用缓存）")
    p.add_argument("--snapshot-id", required=True, help="离线数据集快照标识（如 manifest builtAt / 2026-12-10）")
    p.add_argument(
        "--code-version",
        default=None,
        help="代码版本（默认自动读取 git rev-parse --short HEAD）",
    )
    p.add_argument("--out", required=True, help="评估结果输出 JSON 路径")
    p.add_argument(
        "--cache-dir",
        default=os.path.join(".cache", "eval"),
        help="原始缓存目录（默认 .cache/eval，位于 gitignore 内且与 data/ 隔离）",
    )
    p.add_argument(
        "--cache-ttl-hours",
        type=float,
        default=24.0,
        help="缓存有效期（小时，外部商业源强制封顶 72h）",
    )
    p.add_argument("--bypass-cache", action="store_true", help="忽略本批次已有缓存强制重抓")
    p.add_argument("--ipqc-url", default="https://ipqc.cc", help="ipqc 主站基础 URL")
    p.add_argument(
        "--compare-proxycheck",
        action="store_true",
        help="开启 proxycheck 开/关对比模式（分别查询 ipqc_off 与 ipqc_on）",
    )
    p.add_argument("--ipqc-off-url", default=None, help="关闭 proxycheck 的对照实例 URL（可选）")
    p.add_argument("--ipqc-on-url", default=None, help="开启 proxycheck 的实验实例 URL（可选）")
    p.add_argument(
        "--proxycheck-off-query",
        default="proxycheck=0",
        help="单实例对比时关闭 proxycheck 的查询参数",
    )
    p.add_argument(
        "--proxycheck-on-query",
        default="proxycheck=1",
        help="单实例对比时开启 proxycheck 的查询参数",
    )
    p.add_argument(
        "--skip",
        default="",
        help="跳过指定外部源（逗号分隔，如 scamalytics,ipapi_com）",
    )
    p.add_argument(
        "--sleep",
        type=float,
        default=2.0,
        help="相邻样本查询间隔秒数（默认 2.0）",
    )
    return p


def main(argv: Optional[List[str]] = None) -> int:
    args = build_arg_parser().parse_args(argv)
    with open(args.samples, "r", encoding="utf-8") as fh:
        samples = json.load(fh)
    if not isinstance(samples, list):
        raise ValueError("samples JSON must be a list of sample objects")

    code_version = args.code_version or detect_git_code_version()
    cache = BatchIsolatedCache(
        cache_dir=args.cache_dir,
        batch_id=args.batch_id,
        snapshot_id=args.snapshot_id,
        code_version=code_version,
        default_ttl_hours=args.cache_ttl_hours,
    )
    skip = {s.strip() for s in args.skip.split(",") if s.strip()}
    payload = evaluate_samples(
        samples=samples,
        cache=cache,
        ipqc_url=args.ipqc_url,
        compare_proxycheck=args.compare_proxycheck,
        ipqc_off_url=args.ipqc_off_url,
        ipqc_on_url=args.ipqc_on_url,
        proxycheck_off_query=args.proxycheck_off_query,
        proxycheck_on_query=args.proxycheck_on_query,
        skip_sources=skip,
        proxycheck_api_key=os.environ.get("PROXYCHECK_API_KEY") or None,
        sleep_sec=args.sleep,
        bypass_cache=args.bypass_cache,
        out_path=args.out,
    )
    print(
        f"done batch={args.batch_id} snapshot={args.snapshot_id} code={code_version} "
        f"samples={payload['meta']['sample_count']} out={args.out}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
