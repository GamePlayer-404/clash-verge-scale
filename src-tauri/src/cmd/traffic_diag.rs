use crate::cmd::CmdResult;
use crate::config::{Config, MixedPort};
use crate::utils::network::{NetworkManager, ProxyType};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::net::SocketAddr;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RouteSegmentCheck {
    /// "local" | "entry" | "egress"
    pub id: String,
    pub label: String,
    pub ok: bool,
    pub latency_ms: Option<u32>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct EgressIpProfile {
    pub ip: String,
    pub country_code: String,
    pub country_iso3: String,
    pub country_name: String,
    pub region: String,
    pub city: String,
    pub latitude: f64,
    pub longitude: f64,
    pub asn: u32,
    pub asn_org: String,
    pub company_name: String,
    /// "isp" | "hosting" | "business" | "education" | "government" | "unknown"
    pub asn_type: String,
    pub company_type: String,
    pub is_datacenter: bool,
    pub is_proxy: bool,
    pub is_vpn: bool,
    pub is_abuser: bool,
    pub is_mobile: bool,
    pub reverse_dns: String,
    pub data_source: String,
    /// "strong_residential" | "isp_commercial" | "broadcast_suspect" | "datacenter" | "unknown"
    pub residential_grade: String,
    pub residential_label: String,
    pub residential_reasons: Vec<String>,
    pub residential_claim_mismatch: bool,
    pub geo_mismatch: bool,
    pub rtt_physics_anomaly: bool,
    pub real_distance_km: u32,
    pub fiber_min_ms: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct OriginLocation {
    pub city: String,
    pub region: String,
    pub country: String,
    pub iso3: String,
    pub latitude: f64,
    pub longitude: f64,
    pub isp: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct TrafficMapDiagnosis {
    /// "healthy" | "broken_local" | "broken_entry" | "broken_egress"
    pub overall_status: String,
    /// None when healthy; otherwise "local" | "entry" | "egress"
    pub failed_stage: Option<String>,
    pub summary: String,
    pub checked_at: String,
    pub mixed_port: u16,
    pub proxy_node_name: String,
    pub entry_host: String,
    pub entry_ip: String,
    pub entry_port: u16,
    pub segments: Vec<RouteSegmentCheck>,
    pub egress: Option<EgressIpProfile>,
}

#[derive(Debug, Default, Clone)]
struct RawIpQuery {
    ip: String,
    country_code: String,
    country_name: String,
    region: String,
    city: String,
    latitude: f64,
    longitude: f64,
    asn: u32,
    asn_org: String,
    company_name: String,
    asn_type: String,
    company_type: String,
    is_datacenter: bool,
    is_proxy: bool,
    is_vpn: bool,
    is_abuser: bool,
    is_mobile: bool,
    reverse_dns: String,
    data_source: String,
}

fn normalize_org_type(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "isp" => "isp".to_owned(),
        "hosting" | "datacenter" => "hosting".to_owned(),
        "business" | "commercial" => "business".to_owned(),
        "education" | "edu" => "education".to_owned(),
        "government" | "gov" => "government".to_owned(),
        "banking" => "business".to_owned(),
        _ => "unknown".to_owned(),
    }
}

fn alpha2_to_alpha3(alpha2: &str) -> String {
    let up = alpha2.trim().to_ascii_uppercase();
    if up.len() == 3 {
        return up;
    }
    if up.len() == 2
        && let Some(c) = rust_iso3166::from_alpha2(&up)
    {
        return c.alpha3.to_owned();
    }
    up
}

fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> u32 {
    const EARTH_R: f64 = 6371.0;
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let a = (d_lat / 2.0).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (d_lon / 2.0).sin().powi(2);
    let km = 2.0 * EARTH_R * a.sqrt().min(1.0).asin();
    if km.is_finite() && km >= 0.0 {
        km.round() as u32
    } else {
        0
    }
}

fn node_claims_residential(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    const KEYWORDS: &[&str] = &[
        "家宽",
        "住宅",
        "原生",
        "双isp",
        "双 isp",
        "静态isp",
        "静态住宅",
        "hinet",
        "hkt",
        "hgc",
        "hkbn",
        "att",
        "comcast",
        "verizon",
        "softbank",
        "residential",
        "isp",
    ];
    KEYWORDS.iter().any(|kw| name.contains(kw) || lower.contains(kw))
}

fn is_residential_rdns(ptr: &str) -> bool {
    let p = ptr.trim().to_ascii_lowercase();
    if p.is_empty() {
        return false;
    }
    const PATTERNS: &[&str] = &[
        ".dynamic-ip.hinet.net",
        ".hinet-ip.hinet.net",
        ".dynamic.hinet.net",
        ".seed.net.tw",
        ".so-net.net.tw",
        ".tfn.net.tw",
        ".kbronet.com.tw",
        ".netvigator.com",
        ".hkcable.com.hk",
        ".hkbn.net",
        ".ctinets.com",
        ".bbtec.net",
        ".ocn.ne.jp",
        ".home.ne.jp",
        ".ucom.ne.jp",
        ".plala.or.jp",
        ".dion.ne.jp",
        ".so-net.ne.jp",
        ".mesh.ad.jp",
        ".nuro.jp",
        ".spmode.ne.jp",
        ".kornet.net",
        ".skbroadband.com",
        ".uplus.co.kr",
        ".singnet.com.sg",
        ".starhub.net.sg",
        ".m1net.com.sg",
        ".myrepublic.com.sg",
        ".comcast.net",
        ".res.spectrum.com",
        ".verizon.net",
        ".sbcglobal.net",
        ".att.net",
        ".cox.net",
        ".charter.com",
        ".btcentralplus.com",
        ".virginm.net",
        ".t-ipconnect.de",
        ".proxad.net",
        ".dynamic.",
        ".dsl.",
        ".cable.",
        ".fiber.",
        ".broadband.",
        ".ftth.",
        ".res.",
    ];
    PATTERNS.iter().any(|pat| p.contains(pat))
}

fn is_datacenter_rdns(ptr: &str) -> bool {
    let p = ptr.trim().to_ascii_lowercase();
    if p.is_empty() {
        return false;
    }
    const PATTERNS: &[&str] = &[
        ".amazonaws.com",
        ".googleusercontent.com",
        ".vultrusercontent.com",
        ".digitalocean.com",
        ".linodeusercontent.com",
        ".contaboserver.net",
        ".your-server.de",
        ".hetzner.",
        ".ovh.net",
        ".ovh.ca",
        ".akamaitechnologies.com",
        ".cloudflare.",
        ".choopa.net",
        ".m247.com",
        ".datacamp.",
        ".cloudfront.net",
        ".azure.com",
    ];
    PATTERNS.iter().any(|pat| p.contains(pat))
}

fn classify_egress(
    raw: RawIpQuery,
    node_name: &str,
    claimed_iso: Option<&str>,
    origin_lat: f64,
    origin_lon: f64,
    proxy_http_ms: Option<u32>,
) -> EgressIpProfile {
    let country_iso3 = alpha2_to_alpha3(&raw.country_code);
    let real_distance_km = if raw.latitude.abs() > 0.001 || raw.longitude.abs() > 0.001 {
        haversine_km(origin_lat, origin_lon, raw.latitude, raw.longitude)
    } else {
        0
    };
    let fiber_min_ms = if real_distance_km > 0 {
        ((f64::from(real_distance_km) * 2.0) / 200.0).round().max(2.0) as u32
    } else {
        0
    };

    // Total HTTPS round-trip over proxy cannot be physically faster than 1 light-in-fiber RTT.
    let rtt_physics_anomaly = real_distance_km >= 3500
        && fiber_min_ms >= 35
        && proxy_http_ms.is_some_and(|ms| ms > 0 && f64::from(ms) < f64::from(fiber_min_ms) * 0.72);

    let geo_mismatch = claimed_iso
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some_and(|c| !country_iso3.is_empty() && !c.eq_ignore_ascii_case(&country_iso3));

    let res_ptr = is_residential_rdns(&raw.reverse_dns);
    let dc_ptr = is_datacenter_rdns(&raw.reverse_dns);

    let asn_is_isp = raw.asn_type == "isp";
    let company_is_isp = raw.company_type == "isp";
    let dual_isp = asn_is_isp && company_is_isp;
    let single_isp = asn_is_isp ^ company_is_isp;
    let any_hosting = raw.is_datacenter || raw.asn_type == "hosting" || raw.company_type == "hosting" || dc_ptr;

    let mut reasons: Vec<String> = Vec::new();
    if dual_isp {
        reasons.push("双 ISP 一致（归属公司与 BGP ASN 均为 ISP 运营商）".to_owned());
    } else if single_isp {
        reasons.push(format!(
            "单侧 ISP 不一致（归属={}，BGP ASN={}）",
            raw.company_type, raw.asn_type
        ));
    } else if raw.asn_type != "unknown" || raw.company_type != "unknown" {
        reasons.push(format!("归属类型={} · BGP ASN 类型={}", raw.company_type, raw.asn_type));
    }

    if raw.is_datacenter {
        reasons.push("IP 库标记为数据中心/机房段 (is_datacenter)".to_owned());
    }
    if res_ptr {
        reasons.push(format!("PTR 匹配运营商宽带格式 ({})", raw.reverse_dns));
    } else if dc_ptr {
        reasons.push(format!("PTR 指向云厂商/机房域名 ({})", raw.reverse_dns));
    } else if raw.reverse_dns.is_empty() {
        reasons.push("未查询到 PTR 反向解析记录".to_owned());
    } else {
        reasons.push(format!("PTR 域名：{}", raw.reverse_dns));
    }

    if raw.is_mobile {
        reasons.push("标记为移动蜂窝网络 (Mobile)".to_owned());
    }
    if raw.is_proxy {
        reasons.push("存在 Proxy 共享代理风控标记".to_owned());
    }
    if raw.is_vpn {
        reasons.push("存在 VPN 出口标记".to_owned());
    }
    if raw.is_abuser {
        reasons.push("存在高风控/滥用记录 (Abuser)".to_owned());
    }
    if rtt_physics_anomaly {
        reasons.push(format!(
            "实测代理耗时 ({}ms) 低于光速往返下限 (≈{}ms)，疑似近处机房广播或 Anycast",
            proxy_http_ms.unwrap_or(0),
            fiber_min_ms
        ));
    }

    let (residential_grade, residential_label) = if (single_isp && any_hosting) || rtt_physics_anomaly {
        ("broadcast_suspect", "疑似广播 / 伪住宅")
    } else if any_hosting && !dual_isp {
        ("datacenter", "数据中心 / 机房 IP")
    } else if (dual_isp || raw.is_mobile)
        && !any_hosting
        && !raw.is_proxy
        && !raw.is_vpn
        && !raw.is_abuser
        && (res_ptr || raw.is_mobile)
    {
        ("strong_residential", "住宅 / 家宽特征强")
    } else if dual_isp && !any_hosting {
        if raw.is_proxy || raw.is_vpn || raw.is_abuser {
            ("isp_commercial", "双 ISP（带代理/风控标记）")
        } else {
            ("isp_commercial", "双 ISP / 商宽或静默家宽")
        }
    } else if !any_hosting && (raw.company_type == "business" || raw.asn_type == "business" || res_ptr) {
        ("isp_commercial", "商业宽带 / 非机房 ISP")
    } else if raw.is_datacenter {
        ("datacenter", "数据中心 / 机房 IP")
    } else {
        ("unknown", "属性待定（参考下方明细）")
    };

    let residential_claim_mismatch =
        node_claims_residential(node_name) && matches!(residential_grade, "datacenter" | "broadcast_suspect");

    EgressIpProfile {
        ip: raw.ip,
        country_code: raw.country_code,
        country_iso3,
        country_name: raw.country_name,
        region: raw.region,
        city: raw.city,
        latitude: raw.latitude,
        longitude: raw.longitude,
        asn: raw.asn,
        asn_org: raw.asn_org,
        company_name: raw.company_name,
        asn_type: raw.asn_type,
        company_type: raw.company_type,
        is_datacenter: raw.is_datacenter,
        is_proxy: raw.is_proxy,
        is_vpn: raw.is_vpn,
        is_abuser: raw.is_abuser,
        is_mobile: raw.is_mobile,
        reverse_dns: raw.reverse_dns,
        data_source: raw.data_source,
        residential_grade: residential_grade.to_owned(),
        residential_label: residential_label.to_owned(),
        residential_reasons: reasons,
        residential_claim_mismatch,
        geo_mismatch,
        rtt_physics_anomaly,
        real_distance_km,
        fiber_min_ms,
    }
}

fn parse_ipapi_is(text: &str) -> Option<RawIpQuery> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let ip = v.get("ip")?.as_str()?.trim().to_owned();
    if ip.is_empty() {
        return None;
    }
    let loc = v.get("location");
    let asn = v.get("asn");
    let comp = v.get("company");

    let asn_num = asn
        .and_then(|a| a.get("asn"))
        .and_then(|n| n.as_u64().or_else(|| n.as_str().and_then(|s| s.parse::<u64>().ok())))
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0);

    Some(RawIpQuery {
        ip,
        country_code: loc
            .and_then(|l| l.get("country_code"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_owned(),
        country_name: loc
            .and_then(|l| l.get("country"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_owned(),
        region: loc
            .and_then(|l| l.get("state"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_owned(),
        city: loc
            .and_then(|l| l.get("city"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_owned(),
        latitude: loc
            .and_then(|l| l.get("latitude"))
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0),
        longitude: loc
            .and_then(|l| l.get("longitude"))
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0),
        asn: asn_num,
        asn_org: asn
            .and_then(|a| a.get("org"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_owned(),
        company_name: comp
            .and_then(|c| c.get("name"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_owned(),
        asn_type: normalize_org_type(asn.and_then(|a| a.get("type")).and_then(|s| s.as_str()).unwrap_or("")),
        company_type: normalize_org_type(
            comp.and_then(|c| c.get("type"))
                .and_then(|s| s.as_str())
                .unwrap_or(""),
        ),
        is_datacenter: v.get("is_datacenter").and_then(serde_json::Value::as_bool).unwrap_or(false),
        is_proxy: v.get("is_proxy").and_then(serde_json::Value::as_bool).unwrap_or(false),
        is_vpn: v.get("is_vpn").and_then(serde_json::Value::as_bool).unwrap_or(false),
        is_abuser: v.get("is_abuser").and_then(serde_json::Value::as_bool).unwrap_or(false),
        is_mobile: v.get("is_mobile").and_then(serde_json::Value::as_bool).unwrap_or(false),
        reverse_dns: String::new(),
        data_source: "ipapi.is".to_owned(),
    })
}

fn parse_ip_api_com(text: &str) -> Option<RawIpQuery> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    if v.get("status").and_then(|s| s.as_str()) != Some("success") {
        return None;
    }
    let ip = v.get("query")?.as_str()?.trim().to_owned();
    if ip.is_empty() {
        return None;
    }
    let as_str = v.get("as").and_then(|s| s.as_str()).unwrap_or("");
    let asn_num = as_str
        .split_whitespace()
        .next()
        .and_then(|tok| tok.strip_prefix("AS"))
        .and_then(|n| n.parse::<u32>().ok())
        .unwrap_or(0);
    let hosting = v.get("hosting").and_then(serde_json::Value::as_bool).unwrap_or(false);
    let proxy = v.get("proxy").and_then(serde_json::Value::as_bool).unwrap_or(false);
    let mobile = v.get("mobile").and_then(serde_json::Value::as_bool).unwrap_or(false);
    let org_type = if hosting { "hosting" } else { "isp" };

    Some(RawIpQuery {
        ip,
        country_code: v.get("countryCode").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        country_name: v.get("country").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        region: v.get("regionName").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        city: v.get("city").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        latitude: v.get("lat").and_then(serde_json::Value::as_f64).unwrap_or(0.0),
        longitude: v.get("lon").and_then(serde_json::Value::as_f64).unwrap_or(0.0),
        asn: asn_num,
        asn_org: v
            .get("asname")
            .and_then(|s| s.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| v.get("org").and_then(|s| s.as_str()))
            .unwrap_or("")
            .to_owned(),
        company_name: v.get("isp").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        asn_type: org_type.to_owned(),
        company_type: org_type.to_owned(),
        is_datacenter: hosting,
        is_proxy: proxy,
        is_vpn: false,
        is_abuser: false,
        is_mobile: mobile,
        reverse_dns: v.get("reverse").and_then(|s| s.as_str()).unwrap_or("").trim().to_owned(),
        data_source: "ip-api.com".to_owned(),
    })
}

fn parse_ip_sb(text: &str) -> Option<RawIpQuery> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let ip = v.get("ip")?.as_str()?.trim().to_owned();
    if ip.is_empty() {
        return None;
    }
    let asn_num = v
        .get("asn")
        .and_then(serde_json::Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0);
    Some(RawIpQuery {
        ip,
        country_code: v.get("country_code").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        country_name: v.get("country").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        region: v.get("region").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        city: v.get("city").and_then(|s| s.as_str()).unwrap_or("").to_owned(),
        latitude: v.get("latitude").and_then(serde_json::Value::as_f64).unwrap_or(0.0),
        longitude: v.get("longitude").and_then(serde_json::Value::as_f64).unwrap_or(0.0),
        asn: asn_num,
        asn_org: v
            .get("asn_organization")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_owned(),
        company_name: v
            .get("organization")
            .and_then(|s| s.as_str())
            .or_else(|| v.get("isp").and_then(|s| s.as_str()))
            .unwrap_or("")
            .to_owned(),
        asn_type: "unknown".to_owned(),
        company_type: "unknown".to_owned(),
        data_source: "api.ip.sb".to_owned(),
        ..RawIpQuery::default()
    })
}

fn merge_ip_queries(primary: Option<RawIpQuery>, secondary: Option<RawIpQuery>) -> Option<RawIpQuery> {
    match (primary, secondary) {
        (Some(mut a), Some(b)) => {
            if a.reverse_dns.is_empty() && !b.reverse_dns.is_empty() {
                a.reverse_dns = b.reverse_dns;
            }
            if a.city.is_empty() {
                a.city = b.city;
            }
            if a.region.is_empty() {
                a.region = b.region;
            }
            if a.country_name.is_empty() {
                a.country_name = b.country_name;
            }
            if a.country_code.is_empty() {
                a.country_code = b.country_code;
            }
            if a.latitude.abs() < 0.001 && a.longitude.abs() < 0.001 {
                a.latitude = b.latitude;
                a.longitude = b.longitude;
            }
            if b.is_datacenter {
                a.is_datacenter = true;
            }
            if b.is_proxy {
                a.is_proxy = true;
            }
            if b.is_mobile {
                a.is_mobile = true;
            }
            a.data_source = format!("{} + {}", a.data_source, b.data_source);
            Some(a)
        }
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

async fn lookup_node_entry(node_name: &str) -> Option<(String, u16)> {
    let target = node_name.trim();
    if target.is_empty() {
        return None;
    }

    let find_in_proxies = |seq: &[serde_yaml_ng::Value]| -> Option<(String, u16)> {
        for p in seq {
            let nm = p.get("name").and_then(|v| v.as_str()).map(str::trim).unwrap_or("");
            if nm != target {
                continue;
            }
            let server = p.get("server").and_then(|v| v.as_str()).map(str::trim).unwrap_or("");
            let port = p
                .get("port")
                .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok())))
                .and_then(|n| u16::try_from(n).ok())
                .unwrap_or(0);
            if !server.is_empty() && !server.starts_with("127.0.0.") && port > 0 {
                return Some((server.to_owned(), port));
            }
        }
        None
    };

    {
        let runtime = Config::runtime().await.latest_arc();
        if let Some(cfg) = runtime.config.as_ref()
            && let Some(seq) = cfg.get("proxies").and_then(|v| v.as_sequence())
            && let Some(found) = find_in_proxies(seq)
        {
            return Some(found);
        }
    }

    // Fallback to raw active profile file on disk
    let profiles = Config::profiles().await.latest_arc();
    if let Some(uid) = profiles.current.as_deref()
        && let Ok(item) = profiles.get_item(uid)
        && let Some(file) = item.file.as_deref()
        && let Ok(dir) = crate::utils::dirs::app_profiles_dir()
        && let Ok(raw) = std::fs::read_to_string(dir.join(file))
        && let Ok(doc) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(&raw)
        && let Some(seq) = doc.get("proxies").and_then(|v| v.as_sequence())
    {
        return find_in_proxies(seq);
    }

    None
}

async fn tcp_connect_ms(addr: &str, timeout_ms: u64) -> Option<u32> {
    let t0 = Instant::now();
    if let Ok(Ok(stream)) = tokio::time::timeout(Duration::from_millis(timeout_ms), TcpStream::connect(addr)).await {
        let ms = u32::try_from(t0.elapsed().as_millis()).unwrap_or(9999);
        drop(stream);
        Some(ms.max(1))
    } else {
        None
    }
}

async fn probe_domestic_direct() -> Option<u32> {
    let (a, b) = tokio::join!(
        tcp_connect_ms("223.5.5.5:53", 1800),
        tcp_connect_ms("119.29.29.29:53", 1800),
    );
    match (a, b) {
        (Some(x), Some(y)) => Some(x.min(y)),
        (Some(x), None) | (None, Some(x)) => Some(x),
        (None, None) => None,
    }
}

async fn probe_entry_host(host: &str, port: u16) -> (bool, String, Option<u32>, String) {
    let lookup_res = tokio::time::timeout(Duration::from_millis(2200), tokio::net::lookup_host((host, port))).await;
    let resolved: Option<SocketAddr> = match lookup_res {
        Ok(Ok(mut it)) => it.find(SocketAddr::is_ipv4).or_else(|| it.next()),
        _ => None,
    };

    let Some(sock) = resolved else {
        return (
            false,
            "DNS失败".to_owned(),
            None,
            format!("入口域名 {host} DNS 解析失败"),
        );
    };
    let ip_str = sock.ip().to_string();

    let mut best_ms: Option<u32> = None;
    for _ in 0..2 {
        let t0 = Instant::now();
        if let Ok(Ok(stream)) = tokio::time::timeout(Duration::from_millis(2200), TcpStream::connect(sock)).await {
            let ms = u32::try_from(t0.elapsed().as_millis()).unwrap_or(9999).max(1);
            drop(stream);
            best_ms = Some(best_ms.map_or(ms, |prev| prev.min(ms)));
            break;
        }
    }

    if let Some(ms) = best_ms {
        (
            true,
            ip_str.clone(),
            Some(ms),
            format!("入口 {ip_str}:{port} TCP 握手正常 ({ms} ms)"),
        )
    } else {
        (
            false,
            ip_str.clone(),
            None,
            format!("入口 {host} ({ip_str}:{port}) TCP 握手超时/被拒，可能宕机或线路阻断"),
        )
    }
}

async fn probe_egress_via_proxy() -> (bool, Option<u32>, Option<RawIpQuery>, String) {
    let nm = NetworkManager::new();
    let t0 = Instant::now();

    let ipapi_fut = async {
        let start = Instant::now();
        let resp = nm
            .get("https://api.ipapi.is/", ProxyType::Localhost, Some(7), None, false)
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let ms = u32::try_from(start.elapsed().as_millis()).unwrap_or(9999).max(1);
        parse_ipapi_is(resp.text()).map(|q| (q, ms))
    };

    let ipcom_fut = async {
        let start = Instant::now();
        let resp = nm
            .get(
                "http://ip-api.com/json/?fields=status,country,countryCode,regionName,city,lat,lon,isp,org,as,asname,reverse,mobile,proxy,hosting,query",
                ProxyType::Localhost,
                Some(5),
                None,
                false,
            )
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let ms = u32::try_from(start.elapsed().as_millis()).unwrap_or(9999).max(1);
        parse_ip_api_com(resp.text()).map(|q| (q, ms))
    };

    let (primary_res, secondary_res) = tokio::join!(ipapi_fut, ipcom_fut);
    let best_ms = match (&primary_res, &secondary_res) {
        (Some((_, a)), Some((_, b))) => Some((*a).min(*b)),
        (Some((_, a)), None) | (None, Some((_, a))) => Some(*a),
        (None, None) => None,
    };

    if let Some(merged) = merge_ip_queries(primary_res.map(|(q, _)| q), secondary_res.map(|(q, _)| q)) {
        let detail = format!(
            "代理落地正常 ({} · {} {})",
            merged.ip, merged.country_name, merged.city
        );
        return (true, best_ms, Some(merged), detail);
    }

    // Fallback 1: api.ip.sb
    let sb_start = Instant::now();
    if let Ok(resp) = nm
        .get("https://api.ip.sb/geoip", ProxyType::Localhost, Some(6), None, false)
        .await
        && resp.status().is_success()
        && let Some(parsed) = parse_ip_sb(resp.text())
    {
        let ms = u32::try_from(sb_start.elapsed().as_millis()).unwrap_or(9999).max(1);
        let detail = format!(
            "代理落地正常 ({} · {} {})",
            parsed.ip, parsed.country_name, parsed.city
        );
        return (true, Some(ms), Some(parsed), detail);
    }

    // Fallback 2: Cloudflare / Google 204 to distinguish "IP APIs rate-limited" vs "tunnel truly dead"
    let cf_start = Instant::now();
    if let Ok(resp) = nm
        .get(
            "https://cp.cloudflare.com/generate_204",
            ProxyType::Localhost,
            Some(5),
            None,
            false,
        )
        .await
        && (resp.status().is_success() || resp.status().as_u16() == 204)
    {
        let ms = u32::try_from(cf_start.elapsed().as_millis()).unwrap_or(9999).max(1);
        return (
            true,
            Some(ms),
            None,
            format!("代理隧道连通 ({ms} ms)，但第三方 IP 归属库暂时限流"),
        );
    }

    let elapsed = u32::try_from(t0.elapsed().as_millis()).unwrap_or(0);
    (
        false,
        None,
        None,
        format!("经代理访问海外出口失败/超时（耗时 {elapsed} ms），可能落地机故障、协议错误或凭证失效"),
    )
}

#[tauri::command]
#[specta::specta]
pub async fn traffic_map_diagnose(
    node_name: Option<String>,
    claimed_iso: Option<String>,
    claimed_city: Option<String>,
    origin_lat: f64,
    origin_lon: f64,
) -> CmdResult<TrafficMapDiagnosis> {
    let _ = claimed_city;
    let proxy_node_name = node_name.unwrap_or_default().trim().to_owned();
    let mixed_port = MixedPort::desired().await;
    let checked_at = chrono::Local::now().format("%H:%M:%S").to_string();

    // Stage 1: Domestic direct internet + local Mihomo proxy port
    let core_addr = format!("127.0.0.1:{mixed_port}");
    let (domestic_ms, core_ms) = tokio::join!(probe_domestic_direct(), tcp_connect_ms(&core_addr, 1200));

    let local_ok = domestic_ms.is_some() && core_ms.is_some();
    let local_detail = match (domestic_ms, core_ms) {
        (Some(d), Some(c)) => format!("国内公网连通 ({d} ms) · 本地代理端口 :{mixed_port} 正常 ({c} ms)"),
        (None, _) => "本机无法连接国内公网（223.5.5.5 / 119.29.29.29 均超时），请检查本地网络".to_owned(),
        (Some(d), None) => format!(
            "国内公网正常 ({d} ms)，但 Mihomo 代理端口 127.0.0.1:{mixed_port} 未监听（内核未运行）"
        ),
    };
    let seg_local = RouteSegmentCheck {
        id: "local".to_owned(),
        label: "本机网络与代理内核".to_owned(),
        ok: local_ok,
        latency_ms: domestic_ms,
        detail: local_detail,
    };

    // Stage 2: Proxy entry server TCP handshake (from current active config)
    let entry_lookup = lookup_node_entry(&proxy_node_name).await;
    let (entry_host, entry_port) = entry_lookup.unwrap_or_else(|| (String::new(), 0));

    if !local_ok {
        let seg_entry = RouteSegmentCheck {
            id: "entry".to_owned(),
            label: "代理入口服务器握手".to_owned(),
            ok: false,
            latency_ms: None,
            detail: "因本机网络或内核异常跳过入口检测".to_owned(),
        };
        let seg_egress = RouteSegmentCheck {
            id: "egress".to_owned(),
            label: "海外落地出口与 IP 定位".to_owned(),
            ok: false,
            latency_ms: None,
            detail: "因本机网络或内核异常跳过落地检测".to_owned(),
        };
        return Ok(TrafficMapDiagnosis {
            overall_status: "broken_local".to_owned(),
            failed_stage: Some("local".to_owned()),
            summary: seg_local.detail.clone(),
            checked_at,
            mixed_port,
            proxy_node_name,
            entry_host,
            entry_ip: String::new(),
            entry_port,
            segments: vec![seg_local, seg_entry, seg_egress],
            egress: None,
        });
    }

    // Run Stage 2 (entry TCP) & Stage 3 (real proxy egress + IP geo/residential) concurrently
    let entry_fut = async {
        if !entry_host.is_empty() && entry_port > 0 {
            let (ok, ip, ms, detail) = probe_entry_host(&entry_host, entry_port).await;
            (true, ok, ip, ms, detail)
        } else {
            (
                false,
                true,
                String::new(),
                None,
                "未在静态配置中匹配到该节点入口（动态/演示节点），直接测试代理隧道".to_owned(),
            )
        }
    };

    let ((has_entry_target, entry_ok, entry_ip, entry_ms, entry_detail), (egress_ok, egress_ms, raw_ip, egress_detail)) =
        tokio::join!(entry_fut, probe_egress_via_proxy());

    // If egress actually succeeded (e.g. via dialer-proxy / DoH override), don't flag entry as fatal
    let effective_entry_ok = entry_ok || egress_ok;
    let final_entry_detail = if !entry_ok && egress_ok {
        format!("{entry_detail}（但代理隧道已通过内核转发成功）")
    } else {
        entry_detail
    };

    let seg_entry = RouteSegmentCheck {
        id: "entry".to_owned(),
        label: "代理入口服务器握手".to_owned(),
        ok: effective_entry_ok,
        latency_ms: entry_ms,
        detail: final_entry_detail,
    };

    let egress_profile = raw_ip.map(|raw| {
        classify_egress(
            raw,
            &proxy_node_name,
            claimed_iso.as_deref(),
            origin_lat,
            origin_lon,
            egress_ms,
        )
    });

    let seg_egress = RouteSegmentCheck {
        id: "egress".to_owned(),
        label: "海外落地出口与 IP 定位".to_owned(),
        ok: egress_ok,
        latency_ms: egress_ms,
        detail: egress_detail,
    };

    let (overall_status, failed_stage, summary) = if egress_ok {
        let msg = if let Some(ref eg) = egress_profile {
            if eg.geo_mismatch {
                format!(
                    "全链路连通，但落地位置飘移：实测 {} ({}) · {}",
                    eg.country_name, eg.city, eg.residential_label
                )
            } else if eg.residential_claim_mismatch {
                format!(
                    "全链路连通，但家宽标称与实测不符：实测为 {}",
                    eg.residential_label
                )
            } else {
                format!(
                    "全链路健康 · 实测出口 {} {} ({})",
                    eg.country_name, eg.city, eg.residential_label
                )
            }
        } else {
            "全链路健康，代理隧道正常连通".to_owned()
        };
        ("healthy".to_owned(), None, msg)
    } else if has_entry_target && !entry_ok {
        (
            "broken_entry".to_owned(),
            Some("entry".to_owned()),
            format!("断点定位：本机正常，但无法连接节点入口 {entry_host}:{entry_port}（入口宕机或线路阻断）"),
        )
    } else {
        (
            "broken_egress".to_owned(),
            Some("egress".to_owned()),
            "断点定位：本机与节点入口均可握手，但代理隧道无法访问海外出口（后端落地故障或凭证失效）".to_owned(),
        )
    };

    Ok(TrafficMapDiagnosis {
        overall_status,
        failed_stage,
        summary,
        checked_at,
        mixed_port,
        proxy_node_name,
        entry_host,
        entry_ip,
        entry_port,
        segments: vec![seg_local, seg_entry, seg_egress],
        egress: egress_profile,
    })
}

fn clean_cn_place(raw: &str) -> String {
    let trimmed = raw.trim();
    for suffix in ["维吾尔自治区", "回族自治区", "壮族自治区", "自治区", "特别行政区", "省", "市"] {
        if let Some(stripped) = trimmed.strip_suffix(suffix)
            && !stripped.is_empty()
        {
            return stripped.to_owned();
        }
    }
    trimmed.to_owned()
}

fn parse_bilibili_zone(text: &str) -> Option<OriginLocation> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    if v.get("code").and_then(serde_json::Value::as_i64) != Some(0) {
        return None;
    }
    let d = v.get("data")?;
    let lat = d.get("latitude").and_then(serde_json::Value::as_f64).unwrap_or(0.0);
    let lon = d.get("longitude").and_then(serde_json::Value::as_f64).unwrap_or(0.0);
    if lat.abs() < 0.01 && lon.abs() < 0.01 {
        return None;
    }
    let country = d
        .get("country")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("中国")
        .trim()
        .to_owned();
    let region = clean_cn_place(
        d.get("province")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(""),
    );
    let mut city = clean_cn_place(d.get("city").and_then(serde_json::Value::as_str).unwrap_or(""));
    if city.is_empty() {
        city.clone_from(&region);
    }
    if city.is_empty() {
        return None;
    }
    let isp = d
        .get("isp")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let dial = d.get("country_code").and_then(serde_json::Value::as_i64).unwrap_or(86);
    let iso3 = match dial {
        852 => "HKG",
        853 => "MAC",
        886 => "TWN",
        81 => "JPN",
        82 => "KOR",
        65 => "SGP",
        1 => "USA",
        44 => "GBR",
        49 => "DEU",
        _ if country.contains("香港") => "HKG",
        _ if country.contains("台湾") => "TWN",
        _ if country.contains("澳门") => "MAC",
        _ => "CHN",
    }
    .to_owned();

    Some(OriginLocation {
        city,
        region,
        country,
        iso3,
        latitude: lat,
        longitude: lon,
        isp,
        source: "bilibili-zone".to_owned(),
    })
}

fn parse_direct_ip_api(text: &str) -> Option<OriginLocation> {
    let raw = parse_ip_api_com(text)?;
    if raw.latitude.abs() < 0.01 && raw.longitude.abs() < 0.01 {
        return None;
    }
    let region = clean_cn_place(&raw.region);
    let mut city = clean_cn_place(&raw.city);
    if city.is_empty() {
        city.clone_from(&region);
    }
    if city.is_empty() {
        city.clone_from(&raw.country_name);
    }
    if city.is_empty() {
        return None;
    }
    let iso3 = {
        let code = alpha2_to_alpha3(&raw.country_code);
        if code.is_empty() { "CHN".to_owned() } else { code }
    };
    Some(OriginLocation {
        city,
        region,
        country: if raw.country_name.is_empty() {
            raw.country_code
        } else {
            raw.country_name
        },
        iso3,
        latitude: raw.latitude,
        longitude: raw.longitude,
        isp: raw.company_name,
        source: "ip-api.com".to_owned(),
    })
}

fn parse_direct_ipapi_is(text: &str) -> Option<OriginLocation> {
    let raw = parse_ipapi_is(text)?;
    if raw.latitude.abs() < 0.01 && raw.longitude.abs() < 0.01 {
        return None;
    }
    let region = clean_cn_place(&raw.region);
    let mut city = clean_cn_place(&raw.city);
    if city.is_empty() {
        city.clone_from(&region);
    }
    if city.is_empty() {
        city.clone_from(&raw.country_name);
    }
    if city.is_empty() {
        return None;
    }
    let iso3 = {
        let code = alpha2_to_alpha3(&raw.country_code);
        if code.is_empty() { "CHN".to_owned() } else { code }
    };
    Some(OriginLocation {
        city,
        region,
        country: if raw.country_name.is_empty() {
            raw.country_code
        } else {
            raw.country_name
        },
        iso3,
        latitude: raw.latitude,
        longitude: raw.longitude,
        isp: raw.company_name,
        source: "ipapi.is".to_owned(),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn traffic_map_locate_origin() -> CmdResult<OriginLocation> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) ClashVergeScale/1.2")
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| crate::cmd::CommandFailure::plain(format!("创建直连定位客户端失败: {e}")))?;

    // 1. Primary domestic direct endpoint (bypasses TUN foreign proxy rules via GEOSITE/GEOIP CN DIRECT)
    if let Ok(resp) = client
        .get("https://api.bilibili.com/x/web-interface/zone")
        .send()
        .await
        && resp.status().is_success()
        && let Ok(text) = resp.text().await
        && let Some(loc) = parse_bilibili_zone(&text)
    {
        return Ok(loc);
    }

    // 2. Fallback global localized endpoint
    if let Ok(resp) = client
        .get("http://ip-api.com/json/?lang=zh-CN&fields=status,country,countryCode,regionName,city,isp,lat,lon,query")
        .send()
        .await
        && resp.status().is_success()
        && let Ok(text) = resp.text().await
        && let Some(loc) = parse_direct_ip_api(&text)
    {
        return Ok(loc);
    }

    // 3. Fallback HTTPS global endpoint
    if let Ok(resp) = client.get("https://api.ipapi.is/").send().await
        && resp.status().is_success()
        && let Ok(text) = resp.text().await
        && let Some(loc) = parse_direct_ipapi_is(&text)
    {
        return Ok(loc);
    }

    Err(crate::cmd::CommandFailure::plain(
        "无法自动获取本机真实地理位置，请检查本地网络连接",
    ))
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn classifies_true_residential_hinet_ip() {
        let raw = RawIpQuery {
            ip: "114.32.10.20".to_owned(),
            country_code: "TW".to_owned(),
            country_name: "Taiwan".to_owned(),
            region: "Taipei".to_owned(),
            city: "Taipei".to_owned(),
            latitude: 25.03,
            longitude: 121.56,
            asn: 3462,
            asn_org: "Data Communication Business Group".to_owned(),
            company_name: "Chunghwa Telecom Co., Ltd.".to_owned(),
            asn_type: "isp".to_owned(),
            company_type: "isp".to_owned(),
            is_datacenter: false,
            is_proxy: false,
            is_vpn: false,
            is_abuser: false,
            is_mobile: false,
            reverse_dns: "114-32-10-20.dynamic-ip.hinet.net".to_owned(),
            data_source: "ipapi.is + ip-api.com".to_owned(),
        };
        let profile = classify_egress(raw, "台湾 HiNet 家宽 01", Some("TWN"), 32.06, 118.8, Some(48));
        assert_eq!(profile.country_iso3, "TWN");
        assert_eq!(profile.residential_grade, "strong_residential");
        assert!(!profile.residential_claim_mismatch);
        assert!(!profile.geo_mismatch);
        assert!(!profile.rtt_physics_anomaly);
    }

    #[test]
    fn flags_datacenter_masquerading_as_residential_and_geo_drift() {
        let raw = RawIpQuery {
            ip: "43.135.1.1".to_owned(),
            country_code: "HK".to_owned(),
            country_name: "Hong Kong".to_owned(),
            region: "Hong Kong".to_owned(),
            city: "Hong Kong".to_owned(),
            latitude: 22.32,
            longitude: 114.17,
            asn: 132203,
            asn_org: "Tencent Building".to_owned(),
            company_name: "Tencent Cloud".to_owned(),
            asn_type: "hosting".to_owned(),
            company_type: "hosting".to_owned(),
            is_datacenter: true,
            is_proxy: true,
            is_vpn: false,
            is_abuser: false,
            is_mobile: false,
            reverse_dns: String::new(),
            data_source: "ipapi.is".to_owned(),
        };
        let profile = classify_egress(raw, "日本 东京 原生家宽 01", Some("JPN"), 32.06, 118.8, Some(45));
        assert_eq!(profile.country_iso3, "HKG");
        assert_eq!(profile.residential_grade, "datacenter");
        assert!(profile.residential_claim_mismatch);
        assert!(profile.geo_mismatch);
    }

    #[test]
    fn flags_single_isp_broadcast_and_physics_rtt_anomaly() {
        let raw = RawIpQuery {
            ip: "198.51.100.8".to_owned(),
            country_code: "US".to_owned(),
            country_name: "United States".to_owned(),
            region: "California".to_owned(),
            city: "Los Angeles".to_owned(),
            latitude: 34.05,
            longitude: -118.24,
            asn: 40000,
            asn_org: "Some Hosting ASN".to_owned(),
            company_name: "Some Telecom ISP".to_owned(),
            asn_type: "hosting".to_owned(),
            company_type: "isp".to_owned(),
            is_datacenter: false,
            is_proxy: false,
            is_vpn: false,
            is_abuser: false,
            is_mobile: false,
            reverse_dns: String::new(),
            data_source: "ipapi.is".to_owned(),
        };
        // Nanjing -> LA is ~10,300 km (fiber min ~103ms); 40ms HTTP proves broadcast/Anycast!
        let profile = classify_egress(raw, "美国 洛杉矶 双ISP家宽", Some("USA"), 32.06, 118.8, Some(40));
        assert_eq!(profile.residential_grade, "broadcast_suspect");
        assert!(profile.residential_claim_mismatch);
        assert!(profile.rtt_physics_anomaly);
    }

    #[test]
    fn parses_bilibili_zone_and_strips_cn_suffixes() {
        assert_eq!(clean_cn_place("江苏省"), "江苏");
        assert_eq!(clean_cn_place("南京市"), "南京");
        assert_eq!(clean_cn_place("广西壮族自治区"), "广西");

        let sample = r#"{"code":0,"data":{"addr":"39.144.83.22","country":"中国","province":"江苏省","city":"南京市","isp":"移动","latitude":32.060255,"longitude":118.796877,"country_code":86}}"#;
        let loc = parse_bilibili_zone(sample).expect("valid bilibili zone payload");
        assert_eq!(loc.city, "南京");
        assert_eq!(loc.region, "江苏");
        assert_eq!(loc.iso3, "CHN");
        assert_eq!(loc.isp, "移动");
        assert!((loc.latitude - 32.060255).abs() < 1e-5);
        assert!((loc.longitude - 118.796877).abs() < 1e-5);
    }
}
