use crate::cmd::{CmdResult, CommandFailure};
use base64::Engine as _;
use parking_lot::Mutex;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

#[derive(Debug, Clone, Deserialize)]
struct CompareEntryCfg {
    label: String,
    host: String,
    port: u16,
}

fn resolve_work_dir() -> Option<PathBuf> {
    if let Some(val) = std::env::var_os("CLASH_VERGE_SCALE_WORK_DIR")
        && !val.is_empty()
    {
        return Some(PathBuf::from(val));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        if let Ok(raw) = std::fs::read_to_string(dir.join(".scale-work-dir")) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed));
            }
        }
        let local = dir.join("workspace");
        if local.is_dir() {
            return Some(local);
        }
    }
    None
}

fn resolve_python_cli() -> String {
    if let Ok(py) = std::env::var("CLASH_VERGE_SCALE_PYTHON")
        && !py.trim().is_empty()
    {
        return py.trim().to_owned();
    }
    "python".to_owned()
}

fn resolve_temp_dir() -> PathBuf {
    std::env::temp_dir().join("clash-verge-scale")
}

struct EmbeddedSubState {
    port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

static SUB_SERVER: OnceLock<Mutex<Option<EmbeddedSubState>>> = OnceLock::new();

fn sub_server_cell() -> &'static Mutex<Option<EmbeddedSubState>> {
    SUB_SERVER.get_or_init(|| Mutex::new(None))
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RelayLinkCheck {
    pub name: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RelayArchiveFile {
    pub name: String,
    pub size_kb: f64,
    pub mtime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RelayClientStatus {
    pub client_found: bool,
    pub plan: String,
    pub used: String,
    pub total: String,
    pub residue: String,
    pub pct: f64,
    pub days: String,
    pub expired: String,
    pub archive_files: Vec<RelayArchiveFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RelayServerStatus {
    pub running: bool,
    pub external: bool,
    pub port: u16,
    pub lan_ip: String,
    pub message: String,
    pub local_clash_url: String,
    pub lan_clash_url: String,
    pub android_url: String,
    pub shadowrocket_url: String,
    pub links_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RelayHubOverview {
    pub exists: bool,
    pub has_work_dir: bool,
    pub source_label: String,
    pub node_count: u32,
    pub shareable_uri_count: u32,
    pub rules_count: u32,
    pub groups_count: u32,
    pub updated: String,
    pub remain_text: String,
    pub token_exists: bool,
    pub token_masked: String,
    pub token_len: u32,
    pub link_checks: Vec<RelayLinkCheck>,
    pub recent_log: String,
    pub server: RelayServerStatus,
    pub client_monitor: RelayClientStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RelayUpdateResult {
    pub ok: bool,
    pub exit_code: i32,
    pub output: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RelayEntryProbe {
    pub source: String,
    pub label: String,
    pub host: String,
    pub ip: String,
    pub port: u16,
    pub ok: u32,
    pub total: u32,
    pub retrans: u32,
    pub min_ms: Option<u32>,
    pub avg_ms: Option<u32>,
    pub alive: bool,
}

fn is_tun_or_benchmark_v4(v4: std::net::Ipv4Addr) -> bool {
    let o = v4.octets();
    // 198.18.0.0/15 is Mihomo/Clash TUN fake-ip & RFC 2544 benchmark range
    (o[0] == 198 && (o[1] == 18 || o[1] == 19)) || v4.is_loopback() || v4.is_link_local() || v4.is_unspecified()
}

fn is_virtual_iface_name(name: &str) -> bool {
    let lc = name.to_ascii_lowercase();
    [
        "meta",
        "mihomo",
        "clash",
        "wintun",
        "utun",
        "tun",
        "tap",
        "vethernet",
        "wsl",
        "hyper-v",
        "docker",
        "vmware",
        "virtualbox",
        "vbox",
        "zerotier",
        "tailscale",
        "loopback",
    ]
    .iter()
    .any(|kw| lc.contains(kw))
}

fn detect_lan_ip() -> String {
    // 1. Fast UDP route check — only accept when NOT hijacked by TUN (198.18.0.0/15)
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0")
        && sock.connect("223.5.5.5:53").is_ok()
        && let Ok(addr) = sock.local_addr()
        && let IpAddr::V4(v4) = addr.ip()
        && !is_tun_or_benchmark_v4(v4)
        && v4.is_private()
    {
        return v4.to_string();
    }

    // 2. Enumerate real physical network interfaces (works cleanly even when TUN mode is enabled!)
    use network_interface::NetworkInterfaceConfig as _;
    if let Ok(ifaces) = network_interface::NetworkInterface::show() {
        let mut candidates: Vec<(u8, String)> = Vec::new();
        for iface in ifaces {
            let is_virt = is_virtual_iface_name(&iface.name);
            for addr in iface.addr {
                if let network_interface::Addr::V4(v4_addr) = addr {
                    let ip = v4_addr.ip;
                    if is_tun_or_benchmark_v4(ip) || !ip.is_private() {
                        continue;
                    }
                    let o = ip.octets();
                    let range_rank: u8 = if o[0] == 192 && o[1] == 168 {
                        0
                    } else if o[0] == 10 {
                        1
                    } else {
                        2
                    };
                    let prio = if is_virt { 10 + range_rank } else { range_rank };
                    candidates.push((prio, ip.to_string()));
                }
            }
        }
        candidates.sort_by_key(|(p, _)| *p);
        if let Some((_, best)) = candidates.into_iter().next() {
            return best;
        }
    }

    "127.0.0.1".to_owned()
}

const fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                v4.is_private() || v4.is_loopback() || v4.is_link_local()
            } else {
                v6.is_loopback()
            }
        }
    }
}

fn format_system_time(path: &Path) -> String {
    let Ok(meta) = std::fs::metadata(path) else {
        return "未知".to_owned();
    };
    let Ok(modified) = meta.modified() else {
        return "未知".to_owned();
    };
    let dt: chrono::DateTime<chrono::Local> = modified.into();
    dt.format("%Y-%m-%d %H:%M:%S").to_string()
}

fn build_server_status(running: bool, external: bool, port: u16, message: String) -> RelayServerStatus {
    let lan_ip = detect_lan_ip();
    RelayServerStatus {
        running,
        external,
        port,
        local_clash_url: format!("http://127.0.0.1:{port}/clash.yaml"),
        lan_clash_url: format!("http://{lan_ip}:{port}/clash.yaml"),
        android_url: format!("http://{lan_ip}:{port}/android.yaml"),
        shadowrocket_url: format!("http://{lan_ip}:{port}/sr.txt"),
        links_url: format!("http://{lan_ip}:{port}/links.txt"),
        lan_ip,
        message,
    }
}

async fn probe_external_server(port: u16) -> bool {
    let addr = format!("127.0.0.1:{port}");
    let Ok(Ok(mut stream)) = tokio::time::timeout(Duration::from_millis(350), TcpStream::connect(&addr)).await else {
        return false;
    };
    let req = format!("GET /health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).await.is_err() {
        return false;
    }
    let mut buf = [0_u8; 512];
    let Ok(Ok(n)) = tokio::time::timeout(Duration::from_millis(400), stream.read(&mut buf)).await else {
        return false;
    };
    let text = String::from_utf8_lossy(&buf[..n]);
    text.contains("200 OK") && text.contains("\"status\"")
}

fn read_token_masked(base: &Path) -> (bool, String, u32) {
    let token_path = base.join("token.txt");
    let Ok(raw) = std::fs::read_to_string(&token_path) else {
        return (false, String::new(), 0);
    };
    let tok = raw.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let len = tok.chars().count();
    if len == 0 {
        return (false, String::new(), 0);
    }
    let masked = if len > 10 {
        let prefix: String = tok.chars().take(6).collect();
        let suffix: String = tok.chars().skip(len - 4).collect();
        format!("{prefix}{}{suffix}", "•".repeat(len - 10))
    } else {
        "•".repeat(len)
    };
    (true, masked, u32::try_from(len).unwrap_or(0))
}

fn read_client_monitor_readonly(base: Option<&Path>) -> RelayClientStatus {
    let mut out = RelayClientStatus {
        client_found: false,
        plan: String::new(),
        used: String::new(),
        total: String::new(),
        residue: String::new(),
        pct: 0.0,
        days: String::new(),
        expired: String::new(),
        archive_files: Vec::new(),
    };

    if let Some(prefs_env) = std::env::var_os("CLASH_VERGE_SCALE_CLIENT_PREFS")
        && !prefs_env.is_empty()
    {
        let sp_path = PathBuf::from(prefs_env);
        if let Ok(raw) = std::fs::read_to_string(&sp_path)
            && let Ok(sp) = serde_json::from_str::<serde_json::Value>(&raw)
            && let Some(ui_raw) = sp.get("flutter.api:user_info").and_then(|v| v.as_str())
            && let Ok(ui) = serde_json::from_str::<serde_json::Value>(ui_raw)
        {
            out.client_found = true;
            out.plan = ui.get("planName").and_then(|v| v.as_str()).unwrap_or("").to_owned();
            out.used = ui.get("useTf").and_then(|v| v.as_str()).unwrap_or("").to_owned();
            out.total = ui
                .get("transfer_enable")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            out.residue = ui.get("residue").and_then(|v| v.as_str()).unwrap_or("").to_owned();
            out.pct = ui.get("tfPercentage").and_then(|v| v.as_f64()).unwrap_or(0.0);
            out.days = ui
                .get("days")
                .map(|v| {
                    v.as_str()
                        .map_or_else(|| v.to_string(), std::borrow::ToOwned::to_owned)
                })
                .unwrap_or_default();
            out.expired = ui.get("expired").and_then(|v| v.as_str()).unwrap_or("").to_owned();
        }
    }

    if let Some(base_dir) = base {
        let scan_dir = base_dir.join("archive");
        if let Ok(entries) = std::fs::read_dir(&scan_dir) {
            let mut files: Vec<RelayArchiveFile> = entries
                .flatten()
                .filter_map(|e| {
                    let p = e.path();
                    if !p.is_file() {
                        return None;
                    }
                    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
                    if !matches!(ext.as_str(), "yaml" | "md" | "txt") {
                        return None;
                    }
                    let name = p.file_name()?.to_string_lossy().to_string();
                    let size_kb = (e.metadata().ok()?.len() as f64 / 1024.0 * 10.0).round() / 10.0;
                    let mtime = format_system_time(&p);
                    Some(RelayArchiveFile { name, size_kb, mtime })
                })
                .collect();
            files.sort_by(|a, b| a.name.cmp(&b.name));
            out.archive_files = files;
        }
    }

    out
}

fn parse_link_checks_and_log(base: &Path) -> (Vec<RelayLinkCheck>, String) {
    let log_path = base.join("文档").join("更新日志.txt");
    let Ok(raw) = std::fs::read_to_string(&log_path) else {
        return (Vec::new(), "暂无历史更新日志".to_owned());
    };
    let lines: Vec<&str> = raw.lines().collect();
    let mut checks = Vec::new();
    for line in lines.iter().rev() {
        if let Some((_, rest)) = line.split_once("链接体检:") {
            for tok in rest.split_whitespace() {
                if let Some((k, v)) = tok.split_once(':') {
                    checks.push(RelayLinkCheck {
                        name: k.to_owned(),
                        status: v.to_owned(),
                    });
                }
            }
            break;
        }
    }
    let start = lines.len().saturating_sub(45);
    let tail = lines[start..].join("\n");
    (checks, tail)
}

const URI_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

fn pct_encode(input: &str) -> String {
    utf8_percent_encode(input, URI_ENCODE_SET).to_string()
}

fn format_host_port(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

fn is_dummy_server(server: &str) -> bool {
    let s = server.trim();
    s.is_empty()
        || s.starts_with("127.0.0.")
        || s == "0.0.0.0"
        || s == "::1"
        || s.eq_ignore_ascii_case("localhost")
}

fn yaml_string(val: &serde_yaml_ng::Value, key: &str) -> Option<String> {
    let field = val.get(key)?;
    let s = if let Some(s) = field.as_str() {
        s.trim().to_owned()
    } else if let Some(n) = field.as_i64() {
        n.to_string()
    } else if let Some(n) = field.as_u64() {
        n.to_string()
    } else if let Some(b) = field.as_bool() {
        b.to_string()
    } else {
        return None;
    };
    if s.is_empty() { None } else { Some(s) }
}

fn yaml_u16(val: &serde_yaml_ng::Value, key: &str) -> Option<u16> {
    let field = val.get(key)?;
    if let Some(n) = field.as_u64() {
        return u16::try_from(n).ok();
    }
    field.as_str()?.trim().parse::<u16>().ok()
}

fn yaml_u64(val: &serde_yaml_ng::Value, key: &str) -> Option<u64> {
    let field = val.get(key)?;
    if let Some(n) = field.as_u64() {
        return Some(n);
    }
    field.as_str()?.trim().parse::<u64>().ok()
}

fn yaml_bool(val: &serde_yaml_ng::Value, key: &str) -> Option<bool> {
    let field = val.get(key)?;
    if let Some(b) = field.as_bool() {
        return Some(b);
    }
    if let Some(n) = field.as_u64() {
        return Some(n != 0);
    }
    match field.as_str()?.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

fn yaml_str_list(val: &serde_yaml_ng::Value, key: &str) -> Vec<String> {
    let Some(field) = val.get(key) else {
        return Vec::new();
    };
    if let Some(seq) = field.as_sequence() {
        return seq
            .iter()
            .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(ToOwned::to_owned))
            .collect();
    }
    if let Some(s) = field.as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return vec![trimmed.to_owned()];
        }
    }
    Vec::new()
}

fn yaml_ws_host_path(val: &serde_yaml_ng::Value) -> (Option<String>, Option<String>) {
    let Some(ws) = val.get("ws-opts") else {
        return (None, None);
    };
    let path = yaml_string(ws, "path");
    let host = ws
        .get("headers")
        .and_then(|h| yaml_string(h, "Host").or_else(|| yaml_string(h, "host")));
    (host, path)
}

fn append_param(params: &mut Vec<String>, key: &str, val: Option<&str>) {
    if let Some(v) = val
        && !v.is_empty()
    {
        params.push(format!("{key}={}", pct_encode(v)));
    }
}

fn join_query(base: String, params: &[String], name: &str) -> String {
    let frag = pct_encode(name);
    if params.is_empty() {
        format!("{base}#{frag}")
    } else {
        format!("{base}?{}#{frag}", params.join("&"))
    }
}

fn proxy_to_share_uri(p: &serde_yaml_ng::Value) -> Option<String> {
    let ptype = yaml_string(p, "type")?.to_ascii_lowercase();
    let server = yaml_string(p, "server")?;
    let port = yaml_u16(p, "port")?;
    if is_dummy_server(&server) || port == 0 {
        return None;
    }
    let name = yaml_string(p, "name").unwrap_or_else(|| format!("{server}:{port}"));
    let host_port = format_host_port(&server, port);

    match ptype.as_str() {
        "trojan" => {
            let password = yaml_string(p, "password")?;
            let mut params = Vec::new();
            let sni = yaml_string(p, "sni");
            append_param(&mut params, "sni", sni.as_deref());
            if yaml_bool(p, "skip-cert-verify") == Some(true) {
                params.push("allowInsecure=1".to_owned());
            }
            let fp = yaml_string(p, "client-fingerprint");
            append_param(&mut params, "fp", fp.as_deref());
            let alpn = yaml_str_list(p, "alpn");
            if !alpn.is_empty() {
                append_param(&mut params, "alpn", Some(&alpn.join(",")));
            }
            if let Some(net) = yaml_string(p, "network") {
                let net_lc = net.to_ascii_lowercase();
                if net_lc == "ws" {
                    params.push("type=ws".to_owned());
                    let (ws_host, ws_path) = yaml_ws_host_path(p);
                    append_param(&mut params, "host", ws_host.as_deref());
                    append_param(&mut params, "path", ws_path.as_deref());
                } else if net_lc == "grpc" {
                    params.push("type=grpc".to_owned());
                    let svc = p
                        .get("grpc-opts")
                        .and_then(|g| yaml_string(g, "grpc-service-name"));
                    append_param(&mut params, "serviceName", svc.as_deref());
                }
            }
            let base = format!("trojan://{}@{host_port}", pct_encode(&password));
            Some(join_query(base, &params, &name))
        }
        "ss" => {
            let cipher = yaml_string(p, "cipher")?;
            let password = yaml_string(p, "password")?;
            let userinfo = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(format!("{cipher}:{password}"));
            let mut params = Vec::new();
            if let Some(plugin) = yaml_string(p, "plugin") {
                let plugin_lc = plugin.to_ascii_lowercase();
                if (plugin_lc == "obfs" || plugin_lc == "obfs-local")
                    && let Some(opts) = p.get("plugin-opts")
                {
                    let mut plug_parts = vec!["obfs-local".to_owned()];
                    if let Some(mode) = yaml_string(opts, "mode") {
                        plug_parts.push(format!("obfs={mode}"));
                    }
                    if let Some(host) = yaml_string(opts, "host") {
                        plug_parts.push(format!("obfs-host={host}"));
                    }
                    append_param(&mut params, "plugin", Some(&plug_parts.join(";")));
                }
            }
            let base = format!("ss://{userinfo}@{host_port}");
            Some(join_query(base, &params, &name))
        }
        "vmess" => {
            let uuid = yaml_string(p, "uuid")?;
            let aid = yaml_u64(p, "alterId").unwrap_or(0);
            let cipher = yaml_string(p, "cipher").unwrap_or_else(|| "auto".to_owned());
            let net = yaml_string(p, "network")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_else(|| "tcp".to_owned());
            let tls_enabled = yaml_bool(p, "tls") == Some(true);
            let sni = yaml_string(p, "servername")
                .or_else(|| yaml_string(p, "sni"))
                .unwrap_or_default();
            let fp = yaml_string(p, "client-fingerprint").unwrap_or_default();
            let alpn = yaml_str_list(p, "alpn").join(",");

            let (mut host, mut path, mut header_type) = (String::new(), String::new(), "none".to_owned());
            if net == "ws" {
                let (h, pa) = yaml_ws_host_path(p);
                host = h.unwrap_or_default();
                path = pa.unwrap_or_default();
            } else if net == "grpc" {
                path = p
                    .get("grpc-opts")
                    .and_then(|g| yaml_string(g, "grpc-service-name"))
                    .unwrap_or_default();
            } else if net == "h2" {
                if let Some(h2) = p.get("h2-opts") {
                    host = yaml_str_list(h2, "host").join(",");
                    path = yaml_string(h2, "path").unwrap_or_default();
                }
            } else if net == "http" {
                header_type = "http".to_owned();
                if let Some(ho) = p.get("http-opts") {
                    path = yaml_str_list(ho, "path").into_iter().next().unwrap_or_default();
                    host = ho
                        .get("headers")
                        .and_then(|h| yaml_str_list(h, "Host").into_iter().next())
                        .unwrap_or_default();
                }
            }

            let mut obj = serde_json::Map::new();
            obj.insert("v".to_owned(), serde_json::Value::String("2".to_owned()));
            obj.insert("ps".to_owned(), serde_json::Value::String(name));
            obj.insert("add".to_owned(), serde_json::Value::String(server));
            obj.insert("port".to_owned(), serde_json::Value::String(port.to_string()));
            obj.insert("id".to_owned(), serde_json::Value::String(uuid));
            obj.insert("aid".to_owned(), serde_json::Value::String(aid.to_string()));
            obj.insert("scy".to_owned(), serde_json::Value::String(cipher));
            obj.insert("net".to_owned(), serde_json::Value::String(net));
            obj.insert("type".to_owned(), serde_json::Value::String(header_type));
            obj.insert("host".to_owned(), serde_json::Value::String(host));
            obj.insert("path".to_owned(), serde_json::Value::String(path));
            obj.insert(
                "tls".to_owned(),
                serde_json::Value::String(if tls_enabled { "tls" } else { "" }.to_owned()),
            );
            if !sni.is_empty() {
                obj.insert("sni".to_owned(), serde_json::Value::String(sni));
            }
            if !alpn.is_empty() {
                obj.insert("alpn".to_owned(), serde_json::Value::String(alpn));
            }
            if !fp.is_empty() {
                obj.insert("fp".to_owned(), serde_json::Value::String(fp));
            }
            let json_str = serde_json::to_string(&serde_json::Value::Object(obj)).ok()?;
            let b64 = base64::engine::general_purpose::STANDARD.encode(json_str);
            Some(format!("vmess://{b64}"))
        }
        "vless" => {
            let uuid = yaml_string(p, "uuid")?;
            let encryption = yaml_string(p, "encryption").unwrap_or_else(|| "none".to_owned());
            let net = yaml_string(p, "network")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_else(|| "tcp".to_owned());
            let pbk = p.get("reality-opts").and_then(|r| yaml_string(r, "public-key"));
            let sid = p.get("reality-opts").and_then(|r| yaml_string(r, "short-id"));
            let tls_enabled = yaml_bool(p, "tls") == Some(true);
            let security = if pbk.is_some() {
                "reality"
            } else if tls_enabled {
                "tls"
            } else {
                "none"
            };
            let sni = yaml_string(p, "servername").or_else(|| yaml_string(p, "sni"));
            let fp = yaml_string(p, "client-fingerprint");
            let flow = yaml_string(p, "flow");
            let alpn = yaml_str_list(p, "alpn");

            let mut params = Vec::new();
            append_param(&mut params, "encryption", Some(&encryption));
            append_param(&mut params, "security", Some(security));
            append_param(&mut params, "sni", sni.as_deref());
            append_param(&mut params, "fp", fp.as_deref());
            append_param(&mut params, "pbk", pbk.as_deref());
            append_param(&mut params, "sid", sid.as_deref());
            append_param(&mut params, "flow", flow.as_deref());
            if !alpn.is_empty() {
                append_param(&mut params, "alpn", Some(&alpn.join(",")));
            }
            if yaml_bool(p, "skip-cert-verify") == Some(true) {
                params.push("allowInsecure=1".to_owned());
            }
            append_param(&mut params, "type", Some(&net));
            if net == "ws" || net == "httpupgrade" || net == "xhttp" {
                let (ws_host, ws_path) = yaml_ws_host_path(p);
                append_param(&mut params, "host", ws_host.as_deref());
                append_param(&mut params, "path", ws_path.as_deref());
            } else if net == "grpc" {
                let svc = p
                    .get("grpc-opts")
                    .and_then(|g| yaml_string(g, "grpc-service-name"));
                append_param(&mut params, "serviceName", svc.as_deref());
            }
            let base = format!("vless://{}@{host_port}", pct_encode(&uuid));
            Some(join_query(base, &params, &name))
        }
        "hysteria2" | "hy2" => {
            let password = yaml_string(p, "password").or_else(|| yaml_string(p, "auth"))?;
            let mut params = Vec::new();
            let sni = yaml_string(p, "sni");
            append_param(&mut params, "sni", sni.as_deref());
            if yaml_bool(p, "skip-cert-verify") == Some(true) {
                params.push("insecure=1".to_owned());
            }
            let obfs = yaml_string(p, "obfs");
            let obfs_pw = yaml_string(p, "obfs-password");
            append_param(&mut params, "obfs", obfs.as_deref());
            append_param(&mut params, "obfs-password", obfs_pw.as_deref());
            let mport = yaml_string(p, "ports");
            append_param(&mut params, "mport", mport.as_deref());
            let pin = yaml_string(p, "fingerprint");
            append_param(&mut params, "pinSHA256", pin.as_deref());
            let base = format!("hysteria2://{}@{host_port}", pct_encode(&password));
            Some(join_query(base, &params, &name))
        }
        "tuic" => {
            let uuid = yaml_string(p, "uuid")?;
            let password = yaml_string(p, "password").unwrap_or_default();
            let mut params = Vec::new();
            let sni = yaml_string(p, "sni");
            let cc = yaml_string(p, "congestion-controller");
            let udp_mode = yaml_string(p, "udp-relay-mode");
            let alpn = yaml_str_list(p, "alpn");
            append_param(&mut params, "sni", sni.as_deref());
            append_param(&mut params, "congestion_control", cc.as_deref());
            append_param(&mut params, "udp_relay_mode", udp_mode.as_deref());
            if !alpn.is_empty() {
                append_param(&mut params, "alpn", Some(&alpn.join(",")));
            }
            if yaml_bool(p, "skip-cert-verify") == Some(true) {
                params.push("allow_insecure=1".to_owned());
            }
            if yaml_bool(p, "disable-sni") == Some(true) {
                params.push("disable_sni=1".to_owned());
            }
            let base = format!("tuic://{}:{}@{host_port}", pct_encode(&uuid), pct_encode(&password));
            Some(join_query(base, &params, &name))
        }
        "anytls" => {
            let password = yaml_string(p, "password")?;
            let mut params = Vec::new();
            let sni = yaml_string(p, "sni");
            let alpn = yaml_str_list(p, "alpn");
            append_param(&mut params, "sni", sni.as_deref());
            if !alpn.is_empty() {
                append_param(&mut params, "alpn", Some(&alpn.join(",")));
            }
            if yaml_bool(p, "skip-cert-verify") == Some(true) {
                params.push("insecure=1".to_owned());
            }
            let base = format!("anytls://{}@{host_port}", pct_encode(&password));
            Some(join_query(base, &params, &name))
        }
        "ssr" => {
            let protocol = yaml_string(p, "protocol")?;
            let cipher = yaml_string(p, "cipher")?;
            let obfs = yaml_string(p, "obfs")?;
            let password = yaml_string(p, "password")?;
            let pw_b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(password);
            let mut q = Vec::new();
            if let Some(op) = yaml_string(p, "obfs-param") {
                q.push(format!(
                    "obfsparam={}",
                    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(op)
                ));
            }
            if let Some(pp) = yaml_string(p, "protocol-param") {
                q.push(format!(
                    "protoparam={}",
                    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(pp)
                ));
            }
            q.push(format!(
                "remarks={}",
                base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&name)
            ));
            let raw = format!("{server}:{port}:{protocol}:{cipher}:{obfs}:{pw_b64}/?{}", q.join("&"));
            let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw);
            Some(format!("ssr://{encoded}"))
        }
        "socks5" | "http" => {
            let scheme = if ptype == "http" && yaml_bool(p, "tls") == Some(true) {
                "https"
            } else {
                ptype.as_str()
            };
            let user = yaml_string(p, "username");
            let pass = yaml_string(p, "password");
            let auth = match (user, pass) {
                (Some(u), Some(pw)) => format!("{}:{}@", pct_encode(&u), pct_encode(&pw)),
                (Some(u), None) => format!("{}@", pct_encode(&u)),
                _ => String::new(),
            };
            Some(format!("{scheme}://{auth}{host_port}#{}", pct_encode(&name)))
        }
        _ => None,
    }
}

fn proxies_to_share_uris(proxies: &[serde_yaml_ng::Value]) -> Vec<String> {
    proxies.iter().filter_map(proxy_to_share_uri).collect()
}

fn format_bytes_human(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    const TB: f64 = GB * 1024.0;
    let b = bytes as f64;
    if b >= TB {
        format!("{:.2} TB", b / TB)
    } else if b >= GB {
        format!("{:.1} GB", b / GB)
    } else if b >= MB {
        format!("{:.0} MB", b / MB)
    } else {
        format!("{:.0} KB", b / KB)
    }
}

fn format_extra_remain(extra: &crate::config::PrfExtra) -> String {
    let mut parts = Vec::new();
    if extra.total > 0 {
        let used = extra.upload.saturating_add(extra.download);
        let rem = extra.total.saturating_sub(used);
        parts.push(format!("剩 {}", format_bytes_human(rem)));
    }
    if extra.expire > 0
        && let Ok(ts) = i64::try_from(extra.expire)
        && let Some(dt) = chrono::DateTime::from_timestamp(ts, 0)
    {
        let local = dt.with_timezone(&chrono::Local);
        parts.push(format!("到期 {}", local.format("%Y-%m-%d")));
    }
    if parts.is_empty() {
        "—".to_owned()
    } else {
        parts.join(" · ")
    }
}

fn format_unix_timestamp(ts: usize) -> Option<String> {
    let secs = i64::try_from(ts).ok()?;
    if secs <= 0 {
        return None;
    }
    let dt = chrono::DateTime::from_timestamp(secs, 0)?;
    Some(dt.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M:%S").to_string())
}

fn build_sub_headers(profile_name: &str, suffix: &str, userinfo_header: Option<&str>) -> String {
    let safe_name: String = profile_name
        .chars()
        .filter(|&c| !c.is_control() && !matches!(c, '"' | '\\' | '/' | ':' | '*' | '?' | '<' | '>' | '|'))
        .take(48)
        .collect();
    let display = if safe_name.trim().is_empty() {
        "ClashVergeScale".to_owned()
    } else {
        safe_name.trim().to_owned()
    };
    let ascii_name: String = display
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    let fallback = if ascii_name.is_empty() {
        format!("ClashVergeScale{suffix}.yaml")
    } else {
        format!("{ascii_name}{suffix}.yaml")
    };
    let utf8_name = pct_encode(&format!("{display}{suffix}.yaml"));
    let title_b64 = base64::engine::general_purpose::STANDARD.encode(&display);

    let mut headers = format!(
        "Content-Disposition: attachment; filename=\"{fallback}\"; filename*=UTF-8''{utf8_name}\r\n\
         profile-title: base64:{title_b64}\r\n\
         profile-update-interval: 6\r\n"
    );
    if let Some(ui) = userinfo_header {
        headers.push_str(ui);
    }
    headers
}

fn sanitize_runtime_mapping(cfg: &serde_yaml_ng::Mapping) -> serde_yaml_ng::Mapping {
    const STRIP_KEYS: &[&str] = &[
        "external-controller",
        "external-controller-pipe",
        "external-controller-unix",
        "external-controller-cors",
        "external-ui",
        "secret",
        "tun",
        "profile",
        "find-process-mode",
    ];
    let mut clean = serde_yaml_ng::Mapping::new();
    for (k, v) in cfg {
        if let Some(ks) = k.as_str()
            && STRIP_KEYS.contains(&ks)
        {
            continue;
        }
        clean.insert(k.clone(), v.clone());
    }
    clean
}

fn extract_remain_from_proxies(proxies: &[serde_yaml_ng::Value]) -> Option<String> {
    for p in proxies {
        let srv = p.get("server").and_then(|v| v.as_str()).unwrap_or("");
        let nm = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if is_dummy_server(srv) && (nm.contains("剩余") || nm.contains("到期")) {
            let cleaned = nm
                .replace("剩余流量:", "")
                .replace("剩余流量：", "")
                .replace("剩余:", "")
                .replace("剩余：", "")
                .trim()
                .to_owned();
            if !cleaned.is_empty() {
                return Some(cleaned);
            }
        }
    }
    None
}

struct ActiveProfileSnapshot {
    name: String,
    yaml_bytes: Vec<u8>,
    share_uris: Vec<String>,
    node_count: u32,
    rules_count: u32,
    groups_count: u32,
    updated: String,
    remain_text: String,
    userinfo_header: Option<String>,
    proxies: Vec<serde_yaml_ng::Value>,
}

async fn load_active_profile_snapshot() -> Option<ActiveProfileSnapshot> {
    let profiles = crate::config::Config::profiles().await.latest_arc();
    let current_item = profiles
        .current
        .as_deref()
        .and_then(|uid| profiles.get_item(uid).ok());

    let mut name = "当前激活订阅".to_owned();
    let mut updated = "实时同步".to_owned();
    let mut remain_text = "—".to_owned();
    let mut userinfo_header: Option<String> = None;
    let mut raw_yaml_bytes: Option<Vec<u8>> = None;

    if let Some(item) = current_item {
        if let Some(n) = item
            .name
            .as_deref()
            .map(|s| s.trim().trim_matches('"').trim_matches('\'').trim())
            .filter(|s| !s.is_empty())
        {
            name = n.to_owned();
        }
        if let Some(ts) = item.updated
            && let Some(formatted) = format_unix_timestamp(ts)
        {
            updated = formatted;
        }
        if let Some(extra) = item.extra
            && (extra.total > 0 || extra.expire > 0 || extra.upload > 0 || extra.download > 0)
        {
            userinfo_header = Some(format!(
                "Subscription-Userinfo: upload={}; download={}; total={}; expire={}\r\n",
                extra.upload, extra.download, extra.total, extra.expire
            ));
            remain_text = format_extra_remain(&extra);
        }
        if let Some(file) = item.file.as_deref()
            && let Ok(profiles_dir) = crate::utils::dirs::app_profiles_dir()
        {
            let full_path = profiles_dir.join(file);
            if let Ok(bytes) = std::fs::read(&full_path)
                && !bytes.is_empty()
            {
                if updated == "实时同步" {
                    updated = format_system_time(&full_path);
                }
                raw_yaml_bytes = Some(bytes);
            }
        }
    }

    let parsed_profile = raw_yaml_bytes
        .as_deref()
        .and_then(|b| std::str::from_utf8(b).ok())
        .and_then(|s| serde_yaml_ng::from_str::<serde_yaml_ng::Value>(s).ok());

    let runtime = crate::config::Config::runtime().await.latest_arc();
    let runtime_cfg = runtime.config.as_ref();

    let yaml_bytes = if let Some(bytes) = raw_yaml_bytes {
        bytes
    } else if let Some(cfg) = runtime_cfg {
        let clean = sanitize_runtime_mapping(cfg);
        serde_yaml_ng::to_string(&clean).ok()?.into_bytes()
    } else {
        return None;
    };

    let mut proxies: Vec<serde_yaml_ng::Value> = parsed_profile
        .as_ref()
        .and_then(|v| v.get("proxies"))
        .and_then(|v| v.as_sequence())
        .cloned()
        .unwrap_or_default();

    if proxies.is_empty()
        && let Some(cfg) = runtime_cfg
        && let Some(seq) = cfg.get("proxies").and_then(|v| v.as_sequence())
    {
        proxies = seq.clone();
    }

    let mut rules_count = parsed_profile
        .as_ref()
        .and_then(|v| v.get("rules"))
        .and_then(|v| v.as_sequence())
        .map_or(0, |s| u32::try_from(s.len()).unwrap_or(0));
    if rules_count == 0
        && let Some(cfg) = runtime_cfg
        && let Some(seq) = cfg.get("rules").and_then(|v| v.as_sequence())
    {
        rules_count = u32::try_from(seq.len()).unwrap_or(0);
    }

    let mut groups_count = parsed_profile
        .as_ref()
        .and_then(|v| v.get("proxy-groups"))
        .and_then(|v| v.as_sequence())
        .map_or(0, |s| u32::try_from(s.len()).unwrap_or(0));
    if groups_count == 0
        && let Some(cfg) = runtime_cfg
        && let Some(seq) = cfg.get("proxy-groups").and_then(|v| v.as_sequence())
    {
        groups_count = u32::try_from(seq.len()).unwrap_or(0);
    }

    if remain_text == "—"
        && let Some(extracted) = extract_remain_from_proxies(&proxies)
    {
        remain_text = extracted;
    }

    let node_count = u32::try_from(
        proxies
            .iter()
            .filter(|p| {
                let srv = p.get("server").and_then(|v| v.as_str()).unwrap_or("");
                !is_dummy_server(srv)
            })
            .count(),
    )
    .unwrap_or(0);

    let share_uris = proxies_to_share_uris(&proxies);

    Some(ActiveProfileSnapshot {
        name,
        yaml_bytes,
        share_uris,
        node_count,
        rules_count,
        groups_count,
        updated,
        remain_text,
        userinfo_header,
        proxies,
    })
}

fn work_dir_has_static_subs(base: &Path) -> bool {
    base.join("订阅配置").join("Clash通用.yaml").is_file()
}

#[tauri::command]
#[specta::specta]
pub async fn relay_hub_get_overview() -> CmdResult<RelayHubOverview> {
    let base_opt = resolve_work_dir();
    let has_work_dir = base_opt.is_some();

    let mut exists = false;
    let mut source_label = "等待导入订阅".to_owned();
    let mut node_count: u32 = 0;
    let mut shareable_uri_count: u32 = 0;
    let mut rules_count: u32 = 0;
    let mut groups_count: u32 = 0;
    let mut updated = "等待导入订阅".to_owned();
    let mut remain_text = "—".to_owned();
    let mut token_exists = false;
    let mut token_masked = String::new();
    let mut token_len: u32 = 0;
    let mut link_checks: Vec<RelayLinkCheck> = Vec::new();
    let mut recent_log = String::new();

    let mut loaded_from_work_dir = false;
    if let Some(ref base) = base_opt {
        (token_exists, token_masked, token_len) = read_token_masked(base);
        (link_checks, recent_log) = parse_link_checks_and_log(base);
        let clash_file = base.join("订阅配置").join("Clash通用.yaml");
        if clash_file.is_file() {
            loaded_from_work_dir = true;
            exists = true;
            source_label = "本地脚本工作区".to_owned();
            updated = format_system_time(&clash_file);
            if let Ok(raw) = std::fs::read_to_string(&clash_file)
                && let Ok(val) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(&raw)
            {
                if let Some(proxies) = val.get("proxies").and_then(|v| v.as_sequence()) {
                    for p in proxies {
                        let srv = p.get("server").and_then(|v| v.as_str()).unwrap_or("");
                        let nm = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if is_dummy_server(srv) {
                            if nm.contains("剩余") && remain_text == "—" {
                                remain_text = nm
                                    .replace("剩余:", "")
                                    .replace("剩余：", "")
                                    .trim()
                                    .to_owned();
                            }
                        } else {
                            node_count = node_count.saturating_add(1);
                        }
                    }
                    shareable_uri_count = u32::try_from(proxies_to_share_uris(proxies).len()).unwrap_or(0);
                }
                if let Some(rules) = val.get("rules").and_then(|v| v.as_sequence()) {
                    rules_count = u32::try_from(rules.len()).unwrap_or(0);
                }
                if let Some(groups) = val.get("proxy-groups").and_then(|v| v.as_sequence()) {
                    groups_count = u32::try_from(groups.len()).unwrap_or(0);
                }
            }
            let links_file = base.join("订阅配置").join("链接串.txt");
            if let Ok(links_raw) = std::fs::read_to_string(&links_file) {
                let cnt = links_raw.lines().filter(|l| !l.trim().is_empty()).count();
                if cnt > 0 {
                    shareable_uri_count = u32::try_from(cnt).unwrap_or(shareable_uri_count);
                }
            }
        }
    }

    if !loaded_from_work_dir {
        if let Some(snap) = load_active_profile_snapshot().await {
            exists = true;
            source_label = format!("当前激活订阅：{}", snap.name);
            node_count = snap.node_count;
            shareable_uri_count = u32::try_from(snap.share_uris.len()).unwrap_or(0);
            rules_count = snap.rules_count;
            groups_count = snap.groups_count;
            updated = snap.updated;
            remain_text = snap.remain_text;
        } else {
            source_label = "尚未导入订阅（请先在「订阅」页导入并启用）".to_owned();
        }
    }

    let client_monitor = read_client_monitor_readonly(base_opt.as_deref());

    let embedded_port = sub_server_cell().lock().as_ref().map(|s| s.port);
    let server = if let Some(port) = embedded_port {
        build_server_status(true, false, port, format!("内置订阅服务运行在端口 {port}"))
    } else if probe_external_server(8383).await {
        build_server_status(
            true,
            true,
            8383,
            "检测到外部订阅服务运行在端口 8383（已联动）".to_owned(),
        )
    } else {
        build_server_status(false, false, 8383, "订阅服务未启动".to_owned())
    };

    Ok(RelayHubOverview {
        exists,
        has_work_dir,
        source_label,
        node_count,
        shareable_uri_count,
        rules_count,
        groups_count,
        updated,
        remain_text,
        token_exists,
        token_masked,
        token_len,
        link_checks,
        recent_log,
        server,
        client_monitor,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn relay_hub_run_update() -> CmdResult<RelayUpdateResult> {
    tokio::task::spawn_blocking(|| {
        let Some(base) = resolve_work_dir() else {
            return Err(CommandFailure::plain(
                "未配置订阅工作目录，请设置环境变量 CLASH_VERGE_SCALE_WORK_DIR 指向包含 update_sub.py 的目录",
            ));
        };
        let updater = base.join("update_sub.py");
        if !updater.exists() {
            return Err(CommandFailure::plain(format!("未找到更新脚本: {}", updater.display())));
        }
        let tmp_dir = resolve_temp_dir();
        let _ = std::fs::create_dir_all(&tmp_dir);
        let py = resolve_python_cli();

        let mut cmd = std::process::Command::new(&py);
        cmd.arg("-u")
            .arg(&updater)
            .current_dir(&base)
            .env("TEMP", &tmp_dir)
            .env("TMP", &tmp_dir)
            .env("PYTHONIOENCODING", "utf-8");

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt as _;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd
            .output()
            .map_err(|e| CommandFailure::plain(format!("启动 update_sub.py 失败: {e}")))?;
        let mut combined = String::from_utf8_lossy(&output.stdout).to_string();
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !stderr.trim().is_empty() {
            combined.push('\n');
            combined.push_str(&stderr);
        }
        let code = output.status.code().unwrap_or(-1);
        Ok(RelayUpdateResult {
            ok: output.status.success(),
            exit_code: code,
            output: combined,
        })
    })
    .await
    .map_err(|e| CommandFailure::plain(format!("更新任务执行异常: {e}")))?
}

async fn probe_single_entry(source: String, label: String, host: String, port: u16) -> RelayEntryProbe {
    let resolved_addr: Option<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
        .await
        .ok()
        .and_then(|mut it| it.find(SocketAddr::is_ipv4).or_else(|| it.next()));

    let Some(sock_addr) = resolved_addr else {
        return RelayEntryProbe {
            source,
            label,
            host,
            ip: "DNS失败".to_owned(),
            port,
            ok: 0,
            total: 4,
            retrans: 0,
            min_ms: None,
            avg_ms: None,
            alive: false,
        };
    };

    let ip = sock_addr.ip().to_string();
    let mut rtts: Vec<u32> = Vec::with_capacity(4);
    let mut retrans: u32 = 0;

    for _ in 0..4 {
        let t0 = Instant::now();
        if let Ok(Ok(stream)) = tokio::time::timeout(Duration::from_millis(1800), TcpStream::connect(sock_addr)).await
        {
            let ms = u32::try_from(t0.elapsed().as_millis()).unwrap_or(9999);
            drop(stream);
            rtts.push(ms);
            if ms >= 900 {
                retrans = retrans.saturating_add(1);
            }
        }
        tokio::time::sleep(Duration::from_millis(60)).await;
    }

    let ok = u32::try_from(rtts.len()).unwrap_or(0);
    let min_ms = rtts.iter().copied().min();
    let avg_ms = if rtts.is_empty() {
        None
    } else {
        let sum: u64 = rtts.iter().map(|&v| u64::from(v)).sum();
        u32::try_from(sum / rtts.len() as u64).ok()
    };

    RelayEntryProbe {
        source,
        label,
        host,
        ip,
        port,
        ok,
        total: 4,
        retrans,
        min_ms,
        avg_ms,
        alive: !rtts.is_empty(),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn relay_hub_probe_entries() -> CmdResult<Vec<RelayEntryProbe>> {
    let mut targets: Vec<(String, String, String, u16)> = Vec::new();

    if let Some(base) = resolve_work_dir() {
        let snap_path = base.join("分析与证据").join("上次节点快照.json");
        if let Ok(raw) = std::fs::read_to_string(&snap_path)
            && let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(&raw)
        {
            let mut by_ip: BTreeMap<String, (u16, u32, String)> = BTreeMap::new();
            for item in &arr {
                let ip = item.get("server_ip").and_then(|v| v.as_str()).unwrap_or("").trim();
                let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if ip.is_empty() || name.contains("实时负载") {
                    continue;
                }
                let port = item
                    .get("server_port")
                    .and_then(|v| v.as_u64())
                    .and_then(|p| u16::try_from(p).ok())
                    .unwrap_or(443);
                let entry = by_ip
                    .entry(ip.to_owned())
                    .or_insert_with(|| (port, 0, name.chars().take(18).collect()));
                entry.1 = entry.1.saturating_add(1);
            }
            let mut entries: Vec<(String, u16, u32, String)> = by_ip
                .into_iter()
                .map(|(ip, (port, cnt, sample))| (ip, port, cnt, sample))
                .collect();
            entries.sort_by(|a, b| b.2.cmp(&a.2));
            for (ip, port, cnt, sample) in entries {
                targets.push(("primary".to_owned(), format!("{sample} ({cnt}节点)"), ip, port));
            }
        }

        // Optional user-defined comparison entries in <WORK_DIR>/compare_entries.json
        let cmp_path = base.join("compare_entries.json");
        if let Ok(raw) = std::fs::read_to_string(&cmp_path)
            && let Ok(list) = serde_json::from_str::<Vec<CompareEntryCfg>>(&raw)
        {
            for item in list {
                if !item.host.trim().is_empty() && item.port > 0 {
                    targets.push(("compare".to_owned(), item.label, item.host.trim().to_owned(), item.port));
                }
            }
        }
    }

    // Fallback: extract unique proxy entry servers directly from active Clash Verge profile / runtime config
    if targets.is_empty() {
        let mut proxies_vec: Vec<serde_yaml_ng::Value> = {
            let runtime = crate::config::Config::runtime().await.latest_arc();
            runtime
                .config
                .as_ref()
                .and_then(|cfg| cfg.get("proxies"))
                .and_then(|v| v.as_sequence())
                .cloned()
                .unwrap_or_default()
        };
        if proxies_vec.is_empty()
            && let Some(snap) = load_active_profile_snapshot().await
        {
            proxies_vec = snap.proxies;
        }
        if !proxies_vec.is_empty() {
            let mut by_host: BTreeMap<(String, u16), (u32, String)> = BTreeMap::new();
            for p in &proxies_vec {
                let server = p.get("server").and_then(|v| v.as_str()).unwrap_or("").trim();
                let name = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let port = yaml_u16(p, "port").unwrap_or(0);
                if is_dummy_server(server) || port == 0 {
                    continue;
                }
                let entry = by_host
                    .entry((server.to_owned(), port))
                    .or_insert_with(|| (0, name.chars().take(20).collect()));
                entry.0 = entry.0.saturating_add(1);
            }
            let mut entries: Vec<(String, u16, u32, String)> = by_host
                .into_iter()
                .map(|((h, p), (cnt, sample))| (h, p, cnt, sample))
                .collect();
            entries.sort_by(|a, b| b.2.cmp(&a.2));
            for (host, port, cnt, sample) in entries.into_iter().take(12) {
                targets.push(("primary".to_owned(), format!("{sample} ({cnt}节点)"), host, port));
            }
        }
    }

    let handles: Vec<_> = targets
        .into_iter()
        .map(|(src, lbl, host, port)| tokio::spawn(probe_single_entry(src, lbl, host, port)))
        .collect();

    let mut results = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(res) = h.await {
            results.push(res);
        }
    }

    results.sort_by_key(|r| {
        (
            u8::from(r.source != "primary"),
            u8::from(!r.alive),
            r.avg_ms.unwrap_or(9999),
        )
    });

    Ok(results)
}

fn render_active_profile_response(
    path: &str,
    snap: Option<ActiveProfileSnapshot>,
) -> (&'static str, &'static str, Vec<u8>, String) {
    match path {
        "/" => {
            let summary = match snap.as_ref() {
                Some(s) => format!(
                    "Clash Verge Scale LAN Subscription Server (mode: active_profile)\nProfile: {}\nNodes: {} (Shareable URIs: {})\nEndpoints:\n  /clash.yaml\n  /android.yaml\n  /sr.txt\n  /links.txt\n  /health\n",
                    s.name,
                    s.node_count,
                    s.share_uris.len()
                ),
                None => "Clash Verge Scale LAN Subscription Server\nNo active Clash profile loaded yet.\n".to_owned(),
            };
            ("200 OK", "text/plain; charset=utf-8", summary.into_bytes(), String::new())
        }
        "/health" => {
            let (nodes, uris) = snap
                .as_ref()
                .map_or((0, 0), |s| (s.node_count, s.share_uris.len()));
            let json = format!(
                "{{\"status\":\"ok\",\"source\":\"clash-verge-scale\",\"mode\":\"active_profile\",\"nodes\":{nodes},\"uris\":{uris}}}"
            );
            ("200 OK", "application/json; charset=utf-8", json.into_bytes(), String::new())
        }
        "/clash.yaml" => match snap {
            Some(s) => (
                "200 OK",
                "text/yaml; charset=utf-8",
                s.yaml_bytes,
                build_sub_headers(&s.name, "", s.userinfo_header.as_deref()),
            ),
            None => (
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"No active Clash profile loaded. Import and activate a profile in Clash Verge Scale first.".to_vec(),
                String::new(),
            ),
        },
        "/android.yaml" => match snap {
            Some(s) => (
                "200 OK",
                "text/yaml; charset=utf-8",
                s.yaml_bytes,
                build_sub_headers(&s.name, "-Mobile", s.userinfo_header.as_deref()),
            ),
            None => (
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"No active Clash profile loaded. Import and activate a profile in Clash Verge Scale first.".to_vec(),
                String::new(),
            ),
        },
        "/links.txt" => match snap {
            Some(s) if !s.share_uris.is_empty() => (
                "200 OK",
                "text/plain; charset=utf-8",
                s.share_uris.join("\n").into_bytes(),
                s.userinfo_header.unwrap_or_default(),
            ),
            Some(_) => (
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Active profile has no convertible proxy nodes.".to_vec(),
                String::new(),
            ),
            None => (
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"No active Clash profile loaded.".to_vec(),
                String::new(),
            ),
        },
        "/sr.txt" => match snap {
            Some(s) if !s.share_uris.is_empty() => {
                let b64 = base64::engine::general_purpose::STANDARD.encode(s.share_uris.join("\n"));
                let mut headers = s.userinfo_header.unwrap_or_default();
                let title_b64 = base64::engine::general_purpose::STANDARD.encode(&s.name);
                headers.push_str(&format!(
                    "profile-title: base64:{title_b64}\r\nprofile-update-interval: 6\r\n"
                ));
                ("200 OK", "text/plain; charset=utf-8", b64.into_bytes(), headers)
            }
            Some(_) => (
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Active profile has no convertible proxy nodes.".to_vec(),
                String::new(),
            ),
            None => (
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"No active Clash profile loaded.".to_vec(),
                String::new(),
            ),
        },
        _ => ("404 Not Found", "text/plain; charset=utf-8", b"Not Found".to_vec(), String::new()),
    }
}

async fn handle_sub_connection(mut stream: TcpStream, peer: SocketAddr) {
    if !is_private_ip(peer.ip()) {
        let _ = stream
            .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 18\r\nConnection: close\r\n\r\nForbidden:LAN only")
            .await;
        return;
    }

    let mut buf = [0_u8; 2048];
    let Ok(Ok(n)) = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buf)).await else {
        return;
    };
    if n == 0 {
        return;
    }
    let req_str = String::from_utf8_lossy(&buf[..n]);
    let first_line = req_str.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or("/");

    if method != "GET" && method != "HEAD" {
        let _ = stream
            .write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return;
    }

    let work_sub_dir = resolve_work_dir()
        .filter(|b| work_dir_has_static_subs(b))
        .map(|b| b.join("订阅配置"));

    let (status, ctype, body, extra_headers): (&str, &str, Vec<u8>, String) = if let Some(ref dir) = work_sub_dir {
        let read_sub = |filename: &str| -> Result<Vec<u8>, ()> { std::fs::read(dir.join(filename)).map_err(|_| ()) };
        match path {
            "/" => (
                "200 OK",
                "text/plain; charset=utf-8",
                b"Clash Verge Scale LAN Subscription Server (mode: work_dir)\nEndpoints:\n  /clash.yaml\n  /android.yaml\n  /sr.txt\n  /links.txt\n  /health\n"
                    .to_vec(),
                String::new(),
            ),
            "/health" => (
                "200 OK",
                "application/json; charset=utf-8",
                b"{\"status\":\"ok\",\"source\":\"clash-verge-scale\",\"mode\":\"work_dir\"}".to_vec(),
                String::new(),
            ),
            "/clash.yaml" => match read_sub("Clash通用.yaml") {
                Ok(data) => (
                    "200 OK",
                    "text/yaml; charset=utf-8",
                    data,
                    "Content-Disposition: attachment; filename=\"Scale-Full.yaml\"\r\nprofile-update-interval: 6\r\n"
                        .to_owned(),
                ),
                Err(()) => ("404 Not Found", "text/plain; charset=utf-8", b"Missing Clash yaml".to_vec(), String::new()),
            },
            "/android.yaml" => match read_sub("安卓Clash.yaml").or_else(|()| read_sub("Clash通用.yaml")) {
                Ok(data) => (
                    "200 OK",
                    "text/yaml; charset=utf-8",
                    data,
                    "Content-Disposition: attachment; filename=\"Scale-Android.yaml\"\r\nprofile-update-interval: 6\r\n"
                        .to_owned(),
                ),
                Err(()) => ("404 Not Found", "text/plain; charset=utf-8", b"Missing Android yaml".to_vec(), String::new()),
            },
            "/sr.txt" => match read_sub("Shadowrocket-iOS.txt") {
                Ok(data) => ("200 OK", "text/plain; charset=utf-8", data, String::new()),
                Err(()) => ("404 Not Found", "text/plain; charset=utf-8", b"Missing SR txt".to_vec(), String::new()),
            },
            "/links.txt" => match read_sub("链接串.txt") {
                Ok(data) => ("200 OK", "text/plain; charset=utf-8", data, String::new()),
                Err(()) => ("404 Not Found", "text/plain; charset=utf-8", b"Missing links txt".to_vec(), String::new()),
            },
            _ => ("404 Not Found", "text/plain; charset=utf-8", b"Not Found".to_vec(), String::new()),
        }
    } else {
        let snap = load_active_profile_snapshot().await;
        render_active_profile_response(path, snap)
    };

    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n{extra_headers}Connection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes()).await;
    if method != "HEAD" {
        let _ = stream.write_all(&body).await;
    }
}

#[tauri::command]
#[specta::specta]
pub async fn relay_hub_toggle_sub_server(enable: bool, port: u16) -> CmdResult<RelayServerStatus> {
    let bind_port = if port < 1024 { 8383 } else { port };

    if !enable {
        let prev = sub_server_cell().lock().take();
        if let Some(mut state) = prev {
            if let Some(tx) = state.shutdown_tx.take() {
                let _ = tx.send(());
            }
            return Ok(build_server_status(false, false, state.port, "内置订阅服务已停止".to_owned()));
        }
        if probe_external_server(bind_port).await {
            return Ok(build_server_status(
                true,
                true,
                bind_port,
                "当前由外部命令行 sub_server.py 托管，关闭命令行黑窗后可由本程序接管".to_owned(),
            ));
        }
        return Ok(build_server_status(false, false, bind_port, "订阅服务未运行".to_owned()));
    }

    if let Some(running_port) = sub_server_cell().lock().as_ref().map(|s| s.port) {
        return Ok(build_server_status(
            true,
            false,
            running_port,
            format!("内置订阅服务已在端口 {running_port} 运行"),
        ));
    }

    if probe_external_server(bind_port).await {
        return Ok(build_server_status(
            true,
            true,
            bind_port,
            format!("检测到外部命令行订阅服务已在端口 {bind_port} 运行（已自动联动）"),
        ));
    }

    let listener = TcpListener::bind(("0.0.0.0", bind_port))
        .await
        .map_err(|e| CommandFailure::plain(format!("端口 {bind_port} 启动失败（可能被占用）: {e}")))?;

    let (tx, mut rx) = oneshot::channel::<()>();
    *sub_server_cell().lock() = Some(EmbeddedSubState {
        port: bind_port,
        shutdown_tx: Some(tx),
    });

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut rx => break,
                accept_res = listener.accept() => {
                    if let Ok((stream, peer)) = accept_res {
                        tokio::spawn(handle_sub_connection(stream, peer));
                    }
                }
            }
        }
    });

    Ok(build_server_status(
        true,
        false,
        bind_port,
        format!("内置局域网订阅服务已在端口 {bind_port} 启动"),
    ))
}

#[tauri::command]
#[specta::specta]
pub fn relay_hub_save_token(new_token: String) -> CmdResult<String> {
    let trimmed = new_token.trim();
    if trimmed.len() < 16 {
        return Err(CommandFailure::plain("Token 长度过短，请检查是否复制完整"));
    }
    let Some(base) = resolve_work_dir() else {
        return Err(CommandFailure::plain(
            "未配置订阅工作目录，请设置环境变量 CLASH_VERGE_SCALE_WORK_DIR",
        ));
    };
    let path = base.join("token.txt");
    std::fs::write(&path, format!("{trimmed}\n"))
        .map_err(|e| CommandFailure::plain(format!("保存 token.txt 失败: {e}")))?;
    Ok("Token 已安全保存至本地工作目录".to_owned())
}

#[tauri::command]
#[specta::specta]
pub fn relay_hub_open_target(target: String) -> CmdResult<()> {
    let Some(base) = resolve_work_dir() else {
        return Err(CommandFailure::plain(
            "未配置订阅工作目录，请设置环境变量 CLASH_VERGE_SCALE_WORK_DIR",
        ));
    };
    let dest = match target.as_str() {
        "sub_dir" => base.join("订阅配置"),
        "base_dir" => base,
        "archive_dir" => {
            let a = base.join("archive");
            if a.is_dir() { a } else { base.join("文档") }
        }
        "report" => base.join("文档"),
        "update_log" => base.join("文档").join("更新日志.txt"),
        _ => return Err(CommandFailure::plain("未知打开目标")),
    };
    open::that(&dest).map_err(|e| CommandFailure::plain(format!("打开失败: {e}")))
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn converts_common_clash_protocols_to_share_uris() {
        let yaml = r#"
proxies:
  - name: "剩余流量: 98 GB"
    type: trojan
    server: 127.0.0.1
    port: 443
    password: dummy
  - name: "香港 IEPL 01"
    type: trojan
    server: hk.example.com
    port: 443
    password: 123456
    sni: cdn.example.com
    skip-cert-verify: true
    network: ws
    ws-opts:
      path: /ws
      headers:
        Host: ws.example.com
  - name: "日本 SS"
    type: ss
    server: jp.example.com
    port: 8388
    cipher: aes-128-gcm
    password: secret
    plugin: obfs
    plugin-opts:
      mode: tls
      host: bing.com
  - name: "新加坡 VMess"
    type: vmess
    server: sg.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    alterId: 0
    cipher: auto
    tls: true
    servername: sg.cdn.example.com
    network: ws
    ws-opts:
      path: /v2
      headers:
        Host: sg.cdn.example.com
  - name: "美国 Reality"
    type: vless
    server: 2001:db8::1
    port: 443
    uuid: aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
    tls: true
    flow: xtls-rprx-vision
    servername: www.microsoft.com
    client-fingerprint: chrome
    reality-opts:
      public-key: pubkey123
      short-id: 01ab
  - name: "韩国 Hy2"
    type: hysteria2
    server: kr.example.com
    port: 443
    password: hy2pw
    sni: kr.example.com
    skip-cert-verify: true
    obfs: salamander
    obfs-password: obfspw
  - name: "台湾 TUIC"
    type: tuic
    server: tw.example.com
    port: 443
    uuid: 99999999-8888-7777-6666-555555555555
    password: tuicpw
    sni: tw.example.com
    congestion-controller: bbr
    alpn: [h3]
"#;
        let doc: serde_yaml_ng::Value = serde_yaml_ng::from_str(yaml).unwrap();
        let proxies = doc.get("proxies").unwrap().as_sequence().unwrap();
        let uris = proxies_to_share_uris(proxies);

        assert_eq!(uris.len(), 6, "dummy 127.0.0.1 node must be skipped");
        assert!(uris[0].starts_with("trojan://123456@hk.example.com:443?"));
        assert!(uris[0].contains("sni=cdn.example.com"));
        assert!(uris[0].contains("allowInsecure=1"));
        assert!(uris[0].contains("type=ws"));
        assert!(uris[0].contains("host=ws.example.com"));

        assert!(uris[1].starts_with("ss://"));
        assert!(uris[1].contains("@jp.example.com:8388?plugin="));

        assert!(uris[2].starts_with("vmess://"));
        let vmess_json = String::from_utf8(
            base64::engine::general_purpose::STANDARD
                .decode(uris[2].trim_start_matches("vmess://"))
                .unwrap(),
        )
        .unwrap();
        let vmess_val: serde_json::Value = serde_json::from_str(&vmess_json).unwrap();
        assert_eq!(vmess_val["add"], "sg.example.com");
        assert_eq!(vmess_val["net"], "ws");
        assert_eq!(vmess_val["tls"], "tls");
        assert_eq!(vmess_val["path"], "/v2");

        assert!(uris[3].starts_with("vless://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee@[2001:db8::1]:443?"));
        assert!(uris[3].contains("security=reality"));
        assert!(uris[3].contains("pbk=pubkey123"));
        assert!(uris[3].contains("sid=01ab"));
        assert!(uris[3].contains("flow=xtls-rprx-vision"));

        assert!(uris[4].starts_with("hysteria2://hy2pw@kr.example.com:443?"));
        assert!(uris[4].contains("insecure=1"));
        assert!(uris[4].contains("obfs=salamander"));

        assert!(uris[5].starts_with("tuic://99999999-8888-7777-6666-555555555555:tuicpw@tw.example.com:443?"));
        assert!(uris[5].contains("congestion_control=bbr"));
        assert!(uris[5].contains("alpn=h3"));

        let sr_b64 = base64::engine::general_purpose::STANDARD.encode(uris.join("\n"));
        let decoded = String::from_utf8(base64::engine::general_purpose::STANDARD.decode(sr_b64).unwrap()).unwrap();
        assert_eq!(decoded.lines().count(), 6);
    }

    #[test]
    fn sanitizes_desktop_only_runtime_keys() {
        let yaml = r#"
port: 7890
external-controller: 127.0.0.1:9097
external-controller-pipe: \\.\pipe\verge-mihomo
secret: topsecret
tun:
  enable: true
proxies: []
"#;
        let map: serde_yaml_ng::Mapping = serde_yaml_ng::from_str(yaml).unwrap();
        let clean = sanitize_runtime_mapping(&map);
        assert!(clean.contains_key("port"));
        assert!(clean.contains_key("proxies"));
        assert!(!clean.contains_key("external-controller"));
        assert!(!clean.contains_key("external-controller-pipe"));
        assert!(!clean.contains_key("secret"));
        assert!(!clean.contains_key("tun"));
    }

    #[test]
    fn renders_all_lan_subscription_endpoints_for_active_profile() {
        let mk_snap = || ActiveProfileSnapshot {
            name: "测试专线机场".to_owned(),
            yaml_bytes: b"proxies:\n  - name: HK\n".to_vec(),
            share_uris: vec![
                "trojan://pw@hk.example.com:443#HK".to_owned(),
                "hysteria2://pw@jp.example.com:443#JP".to_owned(),
            ],
            node_count: 2,
            rules_count: 10,
            groups_count: 2,
            updated: "2026-12-13 22:00:00".to_owned(),
            remain_text: "剩 100.0 GB".to_owned(),
            userinfo_header: Some(
                "Subscription-Userinfo: upload=1; download=2; total=100; expire=1800000000\r\n".to_owned(),
            ),
            proxies: Vec::new(),
        };

        let (st, ct, body, _) = render_active_profile_response("/health", Some(mk_snap()));
        assert_eq!(st, "200 OK");
        assert!(ct.contains("application/json"));
        let health = String::from_utf8(body).unwrap();
        assert!(health.contains("\"mode\":\"active_profile\""));
        assert!(health.contains("\"nodes\":2"));
        assert!(health.contains("\"uris\":2"));

        let (st, ct, body, hdr) = render_active_profile_response("/clash.yaml", Some(mk_snap()));
        assert_eq!(st, "200 OK");
        assert!(ct.contains("text/yaml"));
        assert_eq!(body, b"proxies:\n  - name: HK\n");
        assert!(hdr.contains("Content-Disposition:"));
        assert!(hdr.contains("filename*=UTF-8''"));
        assert!(hdr.contains("profile-title: base64:"));
        assert!(hdr.contains("Subscription-Userinfo:"));

        let (st, _, body, hdr) = render_active_profile_response("/sr.txt", Some(mk_snap()));
        assert_eq!(st, "200 OK");
        assert!(hdr.contains("Subscription-Userinfo:"));
        assert!(hdr.contains("profile-title: base64:"));
        let decoded = String::from_utf8(
            base64::engine::general_purpose::STANDARD
                .decode(body)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            decoded,
            "trojan://pw@hk.example.com:443#HK\nhysteria2://pw@jp.example.com:443#JP"
        );

        let (st, _, body, _) = render_active_profile_response("/links.txt", Some(mk_snap()));
        assert_eq!(st, "200 OK");
        assert_eq!(String::from_utf8(body).unwrap(), decoded);

        let (st, _, _, _) = render_active_profile_response("/clash.yaml", None);
        assert_eq!(st, "404 Not Found");
    }
}
