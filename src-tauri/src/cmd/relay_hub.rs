use crate::cmd::{CmdResult, CommandFailure};
use parking_lot::Mutex;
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
    pub node_count: u32,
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

fn detect_lan_ip() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0")
        && sock.connect("223.5.5.5:53").is_ok()
        && let Ok(addr) = sock.local_addr()
    {
        let ip = addr.ip().to_string();
        if !ip.starts_with("127.") {
            return ip;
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

#[tauri::command]
#[specta::specta]
pub async fn relay_hub_get_overview() -> CmdResult<RelayHubOverview> {
    let base_opt = resolve_work_dir();

    let mut exists = false;
    let mut node_count: u32 = 0;
    let mut rules_count: u32 = 0;
    let mut groups_count: u32 = 0;
    let mut updated = "未配置工作目录".to_owned();
    let mut remain_text = "—".to_owned();
    let mut token_exists = false;
    let mut token_masked = String::new();
    let mut token_len: u32 = 0;
    let mut link_checks: Vec<RelayLinkCheck> = Vec::new();
    let mut recent_log =
        "未配置工作目录（可通过环境变量 CLASH_VERGE_SCALE_WORK_DIR 指定本地订阅脚本目录；入口探活可直接检测当前激活订阅）"
            .to_owned();

    if let Some(ref base) = base_opt {
        let clash_file = base.join("订阅配置").join("Clash通用.yaml");
        updated = "未生成".to_owned();
        if clash_file.exists() {
            exists = true;
            updated = format_system_time(&clash_file);
            if let Ok(raw) = std::fs::read_to_string(&clash_file)
                && let Ok(val) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(&raw)
            {
                if let Some(proxies) = val.get("proxies").and_then(|v| v.as_sequence()) {
                    for p in proxies {
                        let srv = p.get("server").and_then(|v| v.as_str()).unwrap_or("");
                        let nm = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if srv.starts_with("127.0.0.") {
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
                }
                if let Some(rules) = val.get("rules").and_then(|v| v.as_sequence()) {
                    rules_count = u32::try_from(rules.len()).unwrap_or(0);
                }
                if let Some(groups) = val.get("proxy-groups").and_then(|v| v.as_sequence()) {
                    groups_count = u32::try_from(groups.len()).unwrap_or(0);
                }
            }
        }
        (token_exists, token_masked, token_len) = read_token_masked(base);
        (link_checks, recent_log) = parse_link_checks_and_log(base);
    } else {
        // Fallback: count nodes/rules/groups from active Clash Verge runtime config
        let runtime = crate::config::Config::runtime().await.latest_arc();
        if let Some(cfg) = runtime.config.as_ref() {
            if let Some(proxies) = cfg.get("proxies").and_then(|v| v.as_sequence()) {
                node_count = u32::try_from(proxies.len()).unwrap_or(0);
            }
            if let Some(rules) = cfg.get("rules").and_then(|v| v.as_sequence()) {
                rules_count = u32::try_from(rules.len()).unwrap_or(0);
            }
            if let Some(groups) = cfg.get("proxy-groups").and_then(|v| v.as_sequence()) {
                groups_count = u32::try_from(groups.len()).unwrap_or(0);
            }
            if node_count > 0 {
                exists = true;
                updated = "来自当前激活订阅".to_owned();
            }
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
        node_count,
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

    // Fallback: extract unique proxy entry servers directly from active Clash Verge runtime config
    if targets.is_empty() {
        let runtime = crate::config::Config::runtime().await.latest_arc();
        if let Some(cfg) = runtime.config.as_ref()
            && let Some(proxies) = cfg.get("proxies").and_then(|v| v.as_sequence())
        {
            let mut by_host: BTreeMap<(String, u16), (u32, String)> = BTreeMap::new();
            for p in proxies {
                let server = p.get("server").and_then(|v| v.as_str()).unwrap_or("").trim();
                let name = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let port = p
                    .get("port")
                    .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok())))
                    .and_then(|v| u16::try_from(v).ok())
                    .unwrap_or(0);
                if server.is_empty() || server.starts_with("127.0.0.") || port == 0 {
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

    let sub_dir = resolve_work_dir().map(|b| b.join("订阅配置"));
    let read_sub = |filename: &str| -> Result<Vec<u8>, ()> {
        let dir = sub_dir.as_ref().ok_or(())?;
        std::fs::read(dir.join(filename)).map_err(|_| ())
    };
    let (status, ctype, body, extra_headers): (&str, &str, Vec<u8>, String) = match path {
        "/health" => (
            "200 OK",
            "application/json; charset=utf-8",
            b"{\"status\":\"ok\",\"source\":\"clash-verge-scale\"}".to_vec(),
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
        "/android.yaml" => match read_sub("安卓Clash.yaml") {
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
