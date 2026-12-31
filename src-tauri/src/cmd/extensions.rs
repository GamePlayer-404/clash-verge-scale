use super::{CmdResult, StringifyErr as _};
use crate::{
    config::{Config, MixedPort},
    core::{
        CoreManager,
        extensions::{
            ExtMihomoSnapshot, ExtProxyGroupSummary, ExtProxyNodeSummary, ExtRuntimeSnapshot, ExtensionPermission,
            ExtensionPreview, ExtensionSource, ExtensionStore, InstalledExtension,
        },
        handle::Handle,
        manager::RunningMode,
    },
    ipc::JsonValue,
    utils::dirs,
};
use clash_verge_proxy_view::{DelayHistory, ProxyMemberRef, ProxyViewV1};
use std::path::PathBuf;

const MAX_SNAPSHOT_GROUPS: usize = 64;
const MAX_SAMPLE_NODES: usize = 12;

#[tauri::command]
#[specta::specta]
pub fn ext_list() -> CmdResult<Vec<InstalledExtension>> {
    ExtensionStore::default_store().stringify_err()?.list().stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_inspect_source(path: String) -> CmdResult<ExtensionPreview> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store.inspect_source(&PathBuf::from(path)).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_install_package(path: String) -> CmdResult<InstalledExtension> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store
        .install_package_with_source(&PathBuf::from(path), ExtensionSource::Package)
        .stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_install_local_dir(dir_path: String) -> CmdResult<InstalledExtension> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store.install_local_dir(&PathBuf::from(dir_path)).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_set_enabled(mod_id: String, enabled: bool) -> CmdResult<InstalledExtension> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store.set_enabled(&mod_id, enabled).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_reload_local(mod_id: String) -> CmdResult<InstalledExtension> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store.reload_local(&mod_id).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_uninstall(mod_id: String, purge_storage: bool) -> CmdResult<()> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store.uninstall(&mod_id, purge_storage).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_export_package(mod_id: String, output_path: String) -> CmdResult<String> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store
        .export_package(&mod_id, &PathBuf::from(output_path))
        .stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_open_extensions_dir() -> CmdResult<()> {
    let dir = dirs::extensions_dir().stringify_err()?;
    std::fs::create_dir_all(&dir).stringify_err()?;
    open::that(dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_get_entry_url(mod_id: String, slot: String) -> CmdResult<String> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store.get_entry_url(&mod_id, &slot).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn ext_bridge_runtime_snapshot(mod_id: String) -> CmdResult<ExtRuntimeSnapshot> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store
        .require_permission(&mod_id, ExtensionPermission::RuntimeRead)
        .stringify_err()?;

    let proxy_mode = Config::clash()
        .await
        .latest_arc()
        .get_mode()
        .unwrap_or_else(|| "rule".to_owned());
    let mixed_port = Some(MixedPort::desired().await);
    let running_mode = CoreManager::global().get_running_mode().to_string();

    let active_profile_name = {
        let profiles = Config::profiles().await;
        let profiles = profiles.latest_arc();
        profiles
            .current
            .as_deref()
            .and_then(|uid| profiles.get_item(uid).ok())
            .and_then(|item| item.name.as_deref())
            .map(str::to_owned)
    };

    let total_nodes = {
        let runtime = Config::runtime().await;
        let runtime = runtime.latest_arc();
        runtime
            .config
            .as_ref()
            .and_then(|cfg| cfg.get("proxies"))
            .and_then(serde_yaml_ng::Value::as_sequence)
            .map_or(0, |seq| u32::try_from(seq.len()).unwrap_or(u32::MAX))
    };

    let (language, theme_mode) = {
        let verge = Config::verge().await;
        let verge = verge.latest_arc();
        (
            verge.language.as_deref().unwrap_or("en").to_owned(),
            verge.theme_mode.as_deref().unwrap_or("system").to_owned(),
        )
    };

    Ok(ExtRuntimeSnapshot {
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        proxy_mode,
        mixed_port,
        running_mode,
        active_profile_name,
        total_nodes,
        language,
        theme_mode,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn ext_bridge_mihomo_snapshot(mod_id: String) -> CmdResult<ExtMihomoSnapshot> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store
        .require_permission(&mod_id, ExtensionPermission::MihomoRead)
        .stringify_err()?;

    if matches!(*CoreManager::global().get_running_mode(), RunningMode::NotRunning) {
        return Ok(ExtMihomoSnapshot {
            groups: Vec::new(),
            total_groups: 0,
        });
    }

    let runtime = Config::runtime().await.latest_arc();
    let mihomo = Handle::mihomo();
    let Ok(view) = crate::feat::proxy_view::load_proxy_view(
        runtime.config.as_ref(),
        mihomo.get_proxies(),
        mihomo.get_proxy_providers(),
    )
    .await
    else {
        return Ok(ExtMihomoSnapshot {
            groups: Vec::new(),
            total_groups: 0,
        });
    };

    Ok(sanitize_proxy_view(&view))
}

#[tauri::command]
#[specta::specta]
pub fn ext_bridge_storage_get(mod_id: String, key: String) -> CmdResult<Option<JsonValue>> {
    let store = ExtensionStore::default_store().stringify_err()?;
    let value = store.storage_get(&mod_id, &key).stringify_err()?;
    value
        .map(|v| serde_json::from_value::<JsonValue>(v).stringify_err())
        .transpose()
}

#[tauri::command]
#[specta::specta]
pub fn ext_bridge_storage_set(mod_id: String, key: String, value: JsonValue) -> CmdResult<()> {
    let store = ExtensionStore::default_store().stringify_err()?;
    let json_val = serde_json::to_value(value).stringify_err()?;
    store.storage_set(&mod_id, &key, json_val).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_bridge_storage_delete(mod_id: String, key: String) -> CmdResult<bool> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store.storage_delete(&mod_id, &key).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn ext_bridge_storage_keys(mod_id: String) -> CmdResult<Vec<String>> {
    let store = ExtensionStore::default_store().stringify_err()?;
    store.storage_keys(&mod_id).stringify_err()
}

fn latest_delay(history: &[DelayHistory]) -> Option<u32> {
    history
        .iter()
        .rev()
        .find(|item| item.delay > 0)
        .map(|item| u32::from(item.delay))
}

fn sanitize_proxy_view(view: &ProxyViewV1) -> ExtMihomoSnapshot {
    let total_groups = u32::try_from(view.groups.len()).unwrap_or(u32::MAX);
    let groups = view
        .groups
        .iter()
        .filter(|g| g.hidden != Some(true))
        .take(MAX_SNAPSHOT_GROUPS)
        .map(|group| {
            let now_name = group.now.as_deref().map(str::to_owned);
            let mut group_delay = latest_delay(&group.history);
            if group_delay.is_none()
                && let Some(selected) = group.now.as_deref()
            {
                group_delay = group.members.iter().find_map(|member| match member {
                    ProxyMemberRef::Node { name, record_id } if name.as_str() == selected => {
                        view.records.get(record_id.as_str()).and_then(|rec| latest_delay(&rec.history))
                    }
                    _ => None,
                });
            }

            let sample_nodes = group
                .members
                .iter()
                .take(MAX_SAMPLE_NODES)
                .map(|member| match member {
                    ProxyMemberRef::Node { name, record_id } => {
                        let rec = view.records.get(record_id.as_str());
                        ExtProxyNodeSummary {
                            name: name.as_str().to_owned(),
                            node_type: rec.map_or_else(|| "Proxy".to_owned(), |r| r.proxy_type.as_str().to_owned()),
                            delay: rec.and_then(|r| latest_delay(&r.history)),
                        }
                    }
                    ProxyMemberRef::Group { name } => ExtProxyNodeSummary {
                        name: name.as_str().to_owned(),
                        node_type: "Group".to_owned(),
                        delay: None,
                    },
                    ProxyMemberRef::Unresolved { name, .. } => ExtProxyNodeSummary {
                        name: name.as_str().to_owned(),
                        node_type: "Unknown".to_owned(),
                        delay: None,
                    },
                })
                .collect();

            ExtProxyGroupSummary {
                name: group.name.as_str().to_owned(),
                group_type: group.proxy_type.as_str().to_owned(),
                now: now_name,
                delay: group_delay,
                node_count: u32::try_from(group.members.len()).unwrap_or(u32::MAX),
                sample_nodes,
            }
        })
        .collect();

    ExtMihomoSnapshot { groups, total_groups }
}
