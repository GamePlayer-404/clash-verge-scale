use crate::utils::dirs;
use anyhow::{Context as _, Result, anyhow, bail};
use chrono::Utc;
use parking_lot::Mutex;
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Read as _};
use std::path::{Component, Path, PathBuf};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

pub const MAX_ARCHIVE_FILES: usize = 200;
pub const MAX_ARCHIVE_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_STORAGE_BYTES: usize = 256 * 1024;
const MAX_STORAGE_KEY_LEN: usize = 128;

static EXT_IO_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum ExtensionPermission {
    #[serde(rename = "runtime:read")]
    RuntimeRead,
    #[serde(rename = "mihomo:read")]
    MihomoRead,
    #[serde(rename = "storage")]
    Storage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PageContribution {
    pub entry: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_zh: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HomeCardContribution {
    pub entry: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_zh: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cols: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionContributions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<PageContribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_card: Option<HomeCardContribution>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionManifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_zh: Option<String>,
    pub version: String,
    pub author: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description_zh: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_scale_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default)]
    pub permissions: Vec<ExtensionPermission>,
    pub contributions: ExtensionContributions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExtensionSource {
    #[serde(alias = "builtin")]
    Package,
    LocalDir { path: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InstalledExtension {
    pub id: String,
    pub manifest: ExtensionManifest,
    pub enabled: bool,
    pub source: ExtensionSource,
    pub installed_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    pub revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionPreview {
    pub manifest: ExtensionManifest,
    pub source_kind: String,
    pub already_installed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub existing_version: Option<String>,
    pub file_count: u32,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtRuntimeSnapshot {
    pub app_version: String,
    pub proxy_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mixed_port: Option<u16>,
    pub running_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_profile_name: Option<String>,
    pub total_nodes: u32,
    pub language: String,
    pub theme_mode: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtProxyNodeSummary {
    pub name: String,
    pub node_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delay: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtProxyGroupSummary {
    pub name: String,
    pub group_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delay: Option<u32>,
    pub node_count: u32,
    pub sample_nodes: Vec<ExtProxyNodeSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtMihomoSnapshot {
    pub groups: Vec<ExtProxyGroupSummary>,
    pub total_groups: u32,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionRegistry {
    schema_version: u32,
    #[serde(default)]
    extensions: Vec<InstalledExtension>,
}

pub struct ExtensionStore {
    root_dir: PathBuf,
}

impl ExtensionStore {
    pub const fn new(root_dir: PathBuf) -> Self {
        Self { root_dir }
    }

    pub fn default_store() -> Result<Self> {
        Ok(Self::new(dirs::extensions_dir()?))
    }

    pub fn packages_dir(&self) -> PathBuf {
        self.root_dir.join("packages")
    }

    pub fn storage_dir(&self) -> PathBuf {
        self.root_dir.join("storage")
    }

    pub fn registry_path(&self) -> PathBuf {
        self.root_dir.join("registry.json")
    }

    pub fn list(&self) -> Result<Vec<InstalledExtension>> {
        let _guard = EXT_IO_LOCK.lock();
        let registry = self.load_registry_unlocked()?;
        Ok(registry.extensions.into_iter().map(hydrate_icon_url).collect())
    }

    pub fn inspect_source(&self, source_path: &Path) -> Result<ExtensionPreview> {
        let _guard = EXT_IO_LOCK.lock();
        let registry = self.load_registry_unlocked()?;
        if source_path.is_dir() {
            let (manifest, file_count, total_bytes) = inspect_directory_source(source_path)?;
            Ok(build_preview(manifest, "localDir", &registry, file_count, total_bytes))
        } else if source_path.is_file() {
            let (manifest, file_count, total_bytes) = inspect_archive_source(source_path)?;
            Ok(build_preview(manifest, "package", &registry, file_count, total_bytes))
        } else {
            bail!("Extension source does not exist: {}", source_path.display());
        }
    }

    pub fn install_package_with_source(
        &self,
        archive_path: &Path,
        source: ExtensionSource,
    ) -> Result<InstalledExtension> {
        let _guard = EXT_IO_LOCK.lock();
        if !archive_path.is_file() {
            bail!("Extension package not found: {}", archive_path.display());
        }
        let sha256 = compute_file_sha256(archive_path)?;
        let packages_dir = self.packages_dir();
        fs::create_dir_all(&packages_dir)?;

        let staging_dir = packages_dir.join(format!(".staging-{}", nanoid::nanoid!(10)));
        fs::create_dir_all(&staging_dir)?;

        let extract_result = extract_archive_to_dir(archive_path, &staging_dir)
            .and_then(|()| load_and_validate_manifest_from_dir(&staging_dir));
        let manifest = match extract_result {
            Ok(manifest) => manifest,
            Err(err) => {
                let _ = fs::remove_dir_all(&staging_dir);
                return Err(err);
            }
        };

        let target_dir = packages_dir.join(&manifest.id);
        if let Err(err) = swap_staging_into_target(&staging_dir, &target_dir, &packages_dir) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(err);
        }

        self.upsert_registry_unlocked(manifest, source, Some(sha256))
    }

    pub fn install_local_dir(&self, dir_path: &Path) -> Result<InstalledExtension> {
        let _guard = EXT_IO_LOCK.lock();
        if !dir_path.is_dir() {
            bail!("Extension directory does not exist: {}", dir_path.display());
        }
        let canonical = dunce::canonicalize(dir_path)
            .with_context(|| format!("Failed to resolve extension directory: {}", dir_path.display()))?;
        let manifest = load_and_validate_manifest_from_dir(&canonical)?;
        let source = ExtensionSource::LocalDir {
            path: canonical.to_string_lossy().into_owned(),
        };
        self.upsert_registry_unlocked(manifest, source, None)
    }

    pub fn set_enabled(&self, mod_id: &str, enabled: bool) -> Result<InstalledExtension> {
        validate_mod_id(mod_id)?;
        let _guard = EXT_IO_LOCK.lock();
        let mut registry = self.load_registry_unlocked()?;
        let entry = registry
            .extensions
            .iter_mut()
            .find(|ext| ext.id == mod_id)
            .ok_or_else(|| anyhow!("Extension '{mod_id}' is not installed"))?;
        entry.enabled = enabled;
        entry.updated_at = Utc::now().to_rfc3339();
        let updated = hydrate_icon_url(entry.clone());
        self.save_registry_unlocked(&registry)?;
        Ok(updated)
    }

    pub fn reload_local(&self, mod_id: &str) -> Result<InstalledExtension> {
        validate_mod_id(mod_id)?;
        let _guard = EXT_IO_LOCK.lock();
        let mut registry = self.load_registry_unlocked()?;
        let entry = registry
            .extensions
            .iter_mut()
            .find(|ext| ext.id == mod_id)
            .ok_or_else(|| anyhow!("Extension '{mod_id}' is not installed"))?;

        let local_path = match &entry.source {
            ExtensionSource::LocalDir { path } => PathBuf::from(path),
            ExtensionSource::Package => {
                bail!("Extension '{mod_id}' is not loaded from a local directory")
            }
        };
        let manifest = load_and_validate_manifest_from_dir(&local_path)?;
        if manifest.id != mod_id {
            bail!(
                "Manifest id '{}' no longer matches installed extension id '{mod_id}'",
                manifest.id
            );
        }
        entry.manifest = manifest;
        entry.revision = entry.revision.saturating_add(1);
        entry.updated_at = Utc::now().to_rfc3339();
        let updated = hydrate_icon_url(entry.clone());
        self.save_registry_unlocked(&registry)?;
        Ok(updated)
    }

    pub fn uninstall(&self, mod_id: &str, purge_storage: bool) -> Result<()> {
        validate_mod_id(mod_id)?;
        let _guard = EXT_IO_LOCK.lock();
        let mut registry = self.load_registry_unlocked()?;
        let idx = registry
            .extensions
            .iter()
            .position(|ext| ext.id == mod_id)
            .ok_or_else(|| anyhow!("Extension '{mod_id}' is not installed"))?;
        let removed = registry.extensions.remove(idx);
        self.save_registry_unlocked(&registry)?;

        if matches!(removed.source, ExtensionSource::Package) {
            let pkg_dir = self.packages_dir().join(mod_id);
            if pkg_dir.exists() {
                let _ = fs::remove_dir_all(&pkg_dir);
            }
        }
        if purge_storage {
            let storage_file = self.storage_file_path(mod_id);
            if storage_file.exists() {
                let _ = fs::remove_file(&storage_file);
            }
        }
        Ok(())
    }

    pub fn export_package(&self, mod_id: &str, output_path: &Path) -> Result<String> {
        validate_mod_id(mod_id)?;
        let _guard = EXT_IO_LOCK.lock();
        let registry = self.load_registry_unlocked()?;
        let ext = registry
            .extensions
            .iter()
            .find(|e| e.id == mod_id)
            .ok_or_else(|| anyhow!("Extension '{mod_id}' is not installed"))?;
        let source_root = self.extension_root_dir(ext);
        let canonical_root = dunce::canonicalize(&source_root)
            .with_context(|| format!("Extension root directory missing: {}", source_root.display()))?;

        let files = collect_exportable_files(&canonical_root)?;
        if let Some(parent) = output_path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent)?;
        }

        let tmp_path = output_path.with_extension(format!("cvsmod.tmp-{}", nanoid::nanoid!(8)));
        let write_result = write_zip_package(&canonical_root, &files, &tmp_path);
        if let Err(err) = write_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
        atomic_replace_file(&tmp_path, output_path)?;
        Ok(output_path.to_string_lossy().into_owned())
    }

    pub fn get_entry_url(&self, mod_id: &str, slot: &str) -> Result<String> {
        validate_mod_id(mod_id)?;
        let _guard = EXT_IO_LOCK.lock();
        let registry = self.load_registry_unlocked()?;
        let ext = registry
            .extensions
            .iter()
            .find(|e| e.id == mod_id)
            .ok_or_else(|| anyhow!("Extension '{mod_id}' is not installed"))?;
        if !ext.enabled {
            bail!("Extension '{mod_id}' is disabled");
        }
        let rel_entry = match slot {
            "page" => ext
                .manifest
                .contributions
                .page
                .as_ref()
                .map(|p| p.entry.as_str())
                .ok_or_else(|| anyhow!("Extension '{mod_id}' has no page contribution"))?,
            "homeCard" | "home_card" | "home-card" => ext
                .manifest
                .contributions
                .home_card
                .as_ref()
                .map(|c| c.entry.as_str())
                .ok_or_else(|| anyhow!("Extension '{mod_id}' has no homeCard contribution"))?,
            other => bail!("Unsupported extension slot '{other}'"),
        };
        Ok(build_asset_url(&ext.id, rel_entry, ext.revision))
    }

    pub fn require_permission(&self, mod_id: &str, permission: ExtensionPermission) -> Result<InstalledExtension> {
        validate_mod_id(mod_id)?;
        let _guard = EXT_IO_LOCK.lock();
        let registry = self.load_registry_unlocked()?;
        let ext = registry
            .extensions
            .iter()
            .find(|e| e.id == mod_id)
            .ok_or_else(|| anyhow!("Extension '{mod_id}' is not installed"))?;
        if !ext.enabled {
            bail!("Extension '{mod_id}' is disabled");
        }
        if !ext.manifest.permissions.contains(&permission) {
            bail!("Extension '{mod_id}' does not declare permission {permission:?}");
        }
        Ok(hydrate_icon_url(ext.clone()))
    }

    pub fn resolve_extension_asset_path(&self, mod_id: &str, rel_path: &str) -> Result<PathBuf> {
        validate_mod_id(mod_id)?;
        let normalized_rel = validate_relative_path(rel_path)?;
        let _guard = EXT_IO_LOCK.lock();
        let registry = self.load_registry_unlocked()?;
        let ext = registry
            .extensions
            .iter()
            .find(|e| e.id == mod_id)
            .ok_or_else(|| anyhow!("Extension '{mod_id}' is not installed"))?;

        if !ext.enabled {
            let allowed_icon = ext
                .manifest
                .icon
                .as_deref()
                .and_then(|icon| validate_relative_path(icon).ok());
            if allowed_icon.as_ref() != Some(&normalized_rel) {
                bail!("Extension '{mod_id}' is disabled; only its declared icon may be accessed");
            }
        }

        let root_dir = self.extension_root_dir(ext);
        let canonical_root = dunce::canonicalize(&root_dir)
            .with_context(|| format!("Extension directory unavailable for '{mod_id}'"))?;
        let candidate = canonical_root.join(&normalized_rel);
        let meta = fs::symlink_metadata(&candidate).with_context(|| format!("Asset not found: {rel_path}"))?;
        if meta.file_type().is_symlink() {
            bail!("Symlink assets are not allowed");
        }
        let canonical_target =
            dunce::canonicalize(&candidate).with_context(|| format!("Asset not found: {rel_path}"))?;
        if !canonical_target.starts_with(&canonical_root) {
            bail!("Asset path escapes extension root");
        }
        if !canonical_target.is_file() {
            bail!("Asset is not a regular file");
        }
        Ok(canonical_target)
    }

    pub fn storage_get(&self, mod_id: &str, key: &str) -> Result<Option<serde_json::Value>> {
        validate_storage_key(key)?;
        self.require_permission(mod_id, ExtensionPermission::Storage)?;
        let _guard = EXT_IO_LOCK.lock();
        let map = self.load_storage_unlocked(mod_id)?;
        Ok(map.get(key).cloned())
    }

    pub fn storage_set(&self, mod_id: &str, key: &str, value: serde_json::Value) -> Result<()> {
        validate_storage_key(key)?;
        self.require_permission(mod_id, ExtensionPermission::Storage)?;
        let _guard = EXT_IO_LOCK.lock();
        let mut map = self.load_storage_unlocked(mod_id)?;
        map.insert(key.to_owned(), value);
        self.save_storage_unlocked(mod_id, &map)
    }

    pub fn storage_delete(&self, mod_id: &str, key: &str) -> Result<bool> {
        validate_storage_key(key)?;
        self.require_permission(mod_id, ExtensionPermission::Storage)?;
        let _guard = EXT_IO_LOCK.lock();
        let mut map = self.load_storage_unlocked(mod_id)?;
        let existed = map.remove(key).is_some();
        if existed {
            self.save_storage_unlocked(mod_id, &map)?;
        }
        Ok(existed)
    }

    pub fn storage_keys(&self, mod_id: &str) -> Result<Vec<String>> {
        self.require_permission(mod_id, ExtensionPermission::Storage)?;
        let _guard = EXT_IO_LOCK.lock();
        let map = self.load_storage_unlocked(mod_id)?;
        Ok(map.into_keys().collect())
    }

    fn extension_root_dir(&self, ext: &InstalledExtension) -> PathBuf {
        match &ext.source {
            ExtensionSource::LocalDir { path } => PathBuf::from(path),
            ExtensionSource::Package => self.packages_dir().join(&ext.id),
        }
    }

    fn storage_file_path(&self, mod_id: &str) -> PathBuf {
        self.storage_dir().join(format!("{mod_id}.json"))
    }

    fn load_registry_unlocked(&self) -> Result<ExtensionRegistry> {
        let path = self.registry_path();
        if !path.exists() {
            return Ok(ExtensionRegistry {
                schema_version: 1,
                extensions: Vec::new(),
            });
        }
        let raw = fs::read_to_string(&path)
            .with_context(|| format!("Failed to read extensions registry: {}", path.display()))?;
        let registry: ExtensionRegistry = serde_json::from_str(&raw)
            .with_context(|| format!("Failed to parse extensions registry: {}", path.display()))?;
        Ok(registry)
    }

    fn save_registry_unlocked(&self, registry: &ExtensionRegistry) -> Result<()> {
        fs::create_dir_all(&self.root_dir)?;
        let bytes = serde_json::to_vec_pretty(registry)?;
        let path = self.registry_path();
        let tmp = self.root_dir.join(format!("registry.json.tmp-{}", nanoid::nanoid!(8)));
        fs::write(&tmp, bytes)?;
        atomic_replace_file(&tmp, &path)
    }

    fn upsert_registry_unlocked(
        &self,
        manifest: ExtensionManifest,
        source: ExtensionSource,
        sha256: Option<String>,
    ) -> Result<InstalledExtension> {
        let mut registry = self.load_registry_unlocked()?;
        registry.schema_version = 1;
        let now = Utc::now().to_rfc3339();
        let id = manifest.id.clone();

        let item = if let Some(existing) = registry.extensions.iter_mut().find(|e| e.id == id) {
            existing.manifest = manifest;
            existing.source = source;
            existing.updated_at = now;
            existing.sha256 = sha256;
            existing.revision = existing.revision.saturating_add(1);
            hydrate_icon_url(existing.clone())
        } else {
            let created = InstalledExtension {
                id,
                manifest,
                enabled: true,
                source,
                installed_at: now.clone(),
                updated_at: now,
                sha256,
                revision: 1,
                icon_url: None,
            };
            let hydrated = hydrate_icon_url(created);
            registry.extensions.push(hydrated.clone());
            hydrated
        };

        self.save_registry_unlocked(&registry)?;
        Ok(item)
    }

    fn load_storage_unlocked(&self, mod_id: &str) -> Result<BTreeMap<String, serde_json::Value>> {
        let path = self.storage_file_path(mod_id);
        if !path.exists() {
            return Ok(BTreeMap::new());
        }
        let raw = fs::read_to_string(&path)
            .with_context(|| format!("Failed to read storage for extension '{mod_id}'"))?;
        let map: BTreeMap<String, serde_json::Value> = serde_json::from_str(&raw)
            .with_context(|| format!("Failed to parse storage for extension '{mod_id}'"))?;
        Ok(map)
    }

    fn save_storage_unlocked(&self, mod_id: &str, map: &BTreeMap<String, serde_json::Value>) -> Result<()> {
        let bytes = serde_json::to_vec(map)?;
        if bytes.len() > MAX_STORAGE_BYTES {
            bail!(
                "Extension '{mod_id}' storage quota exceeded ({} > {} bytes)",
                bytes.len(),
                MAX_STORAGE_BYTES
            );
        }
        let dir = self.storage_dir();
        fs::create_dir_all(&dir)?;
        let path = self.storage_file_path(mod_id);
        let tmp = dir.join(format!("{mod_id}.json.tmp-{}", nanoid::nanoid!(8)));
        fs::write(&tmp, bytes)?;
        atomic_replace_file(&tmp, &path)
    }
}

pub fn build_asset_url(mod_id: &str, rel_path: &str, revision: u64) -> String {
    let cleaned = rel_path.replace('\\', "/");
    let cleaned = cleaned.trim_start_matches('/');
    #[cfg(windows)]
    {
        format!("http://scale-ext.localhost/{mod_id}/{cleaned}?rev={revision}")
    }
    #[cfg(not(windows))]
    {
        format!("scale-ext://localhost/{mod_id}/{cleaned}?rev={revision}")
    }
}

fn hydrate_icon_url(mut ext: InstalledExtension) -> InstalledExtension {
    ext.icon_url = ext
        .manifest
        .icon
        .as_deref()
        .map(|icon| build_asset_url(&ext.id, icon, ext.revision));
    ext
}

pub fn validate_mod_id(id: &str) -> Result<()> {
    let bytes = id.as_bytes();
    if bytes.len() < 2 || bytes.len() > 64 {
        bail!("Invalid extension id '{id}': length must be between 2 and 64 characters");
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        bail!("Invalid extension id '{id}': must start with a lowercase letter or digit");
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
    {
        bail!("Invalid extension id '{id}': only [a-z0-9_-] characters are allowed");
    }
    Ok(())
}

pub fn validate_relative_path(raw: &str) -> Result<PathBuf> {
    if raw.is_empty() || raw.contains('\0') {
        bail!("Invalid relative path: path is empty or contains NUL");
    }
    if raw.starts_with('/') || raw.starts_with('\\') {
        bail!("Invalid relative path '{raw}': absolute paths are forbidden");
    }
    let normalized = raw.replace('\\', "/");
    let mut out = PathBuf::new();
    for segment in normalized.split('/') {
        if segment.is_empty() {
            bail!("Invalid relative path '{raw}': empty path segment");
        }
        if segment == "." || segment == ".." || segment.contains(':') {
            bail!("Invalid relative path '{raw}': traversal or drive prefix forbidden");
        }
        out.push(segment);
    }
    if out.as_os_str().is_empty() {
        bail!("Invalid relative path '{raw}': empty path");
    }
    for comp in out.components() {
        if !matches!(comp, Component::Normal(_)) {
            bail!("Invalid relative path '{raw}': non-normal component");
        }
    }
    Ok(out)
}

fn validate_storage_key(key: &str) -> Result<()> {
    if key.is_empty() || key.len() > MAX_STORAGE_KEY_LEN {
        bail!("Storage key length must be between 1 and {MAX_STORAGE_KEY_LEN} characters");
    }
    if key.contains('\0') {
        bail!("Storage key cannot contain NUL characters");
    }
    Ok(())
}

pub fn validate_manifest(manifest: &ExtensionManifest, root_dir: Option<&Path>) -> Result<()> {
    if manifest.schema_version != 1 {
        bail!(
            "Unsupported manifest schemaVersion {} (expected 1)",
            manifest.schema_version
        );
    }
    validate_mod_id(&manifest.id)?;
    if manifest.name.trim().is_empty() {
        bail!("Manifest 'name' must not be empty");
    }
    if manifest.version.trim().is_empty() {
        bail!("Manifest 'version' must not be empty");
    }
    if manifest.author.trim().is_empty() {
        bail!("Manifest 'author' must not be empty");
    }
    if manifest.description.trim().is_empty() {
        bail!("Manifest 'description' must not be empty");
    }
    if manifest.contributions.page.is_none() && manifest.contributions.home_card.is_none() {
        bail!("Manifest must declare at least one contribution ('page' or 'homeCard')");
    }

    if let Some(page) = &manifest.contributions.page {
        if page.title.trim().is_empty() {
            bail!("Manifest page contribution 'title' must not be empty");
        }
        let rel = validate_relative_path(&page.entry)?;
        verify_optional_file(root_dir, &rel, "page.entry")?;
    }
    if let Some(card) = &manifest.contributions.home_card {
        if card.title.trim().is_empty() {
            bail!("Manifest homeCard contribution 'title' must not be empty");
        }
        let rel = validate_relative_path(&card.entry)?;
        verify_optional_file(root_dir, &rel, "homeCard.entry")?;
    }
    if let Some(icon) = &manifest.icon {
        let rel = validate_relative_path(icon)?;
        verify_optional_file(root_dir, &rel, "icon")?;
    }
    Ok(())
}

fn verify_optional_file(root_dir: Option<&Path>, rel: &Path, field: &str) -> Result<()> {
    let Some(root) = root_dir else {
        return Ok(());
    };
    let canonical_root = dunce::canonicalize(root)?;
    let full = canonical_root.join(rel);
    let meta = fs::symlink_metadata(&full)
        .with_context(|| format!("Manifest field '{field}' references missing file '{}'", rel.display()))?;
    if meta.file_type().is_symlink() {
        bail!("Manifest field '{field}' cannot reference a symlink");
    }
    let canonical = dunce::canonicalize(&full)?;
    if !canonical.starts_with(&canonical_root) || !canonical.is_file() {
        bail!("Manifest field '{field}' must resolve to a regular file inside the extension");
    }
    Ok(())
}

fn load_and_validate_manifest_from_dir(root_dir: &Path) -> Result<ExtensionManifest> {
    let manifest_path = root_dir.join("manifest.json");
    if !manifest_path.is_file() {
        bail!("Missing manifest.json in {}", root_dir.display());
    }
    let raw = fs::read_to_string(&manifest_path)
        .with_context(|| format!("Failed to read {}", manifest_path.display()))?;
    let manifest: ExtensionManifest = serde_json::from_str(&raw)
        .with_context(|| format!("Failed to parse manifest.json in {}", root_dir.display()))?;
    validate_manifest(&manifest, Some(root_dir))?;
    Ok(manifest)
}

fn build_preview(
    manifest: ExtensionManifest,
    source_kind: &str,
    registry: &ExtensionRegistry,
    file_count: u32,
    total_bytes: u64,
) -> ExtensionPreview {
    let existing = registry.extensions.iter().find(|e| e.id == manifest.id);
    ExtensionPreview {
        manifest,
        source_kind: source_kind.to_owned(),
        already_installed: existing.is_some(),
        existing_version: existing.map(|e| e.manifest.version.clone()),
        file_count,
        total_bytes,
    }
}

fn inspect_directory_source(dir: &Path) -> Result<(ExtensionManifest, u32, u64)> {
    let canonical = dunce::canonicalize(dir)?;
    let manifest = load_and_validate_manifest_from_dir(&canonical)?;
    let files = collect_exportable_files(&canonical)?;
    let mut total_bytes: u64 = 0;
    for rel in &files {
        let size = fs::metadata(canonical.join(rel))?.len();
        total_bytes = total_bytes.saturating_add(size);
        if total_bytes > MAX_ARCHIVE_BYTES {
            bail!("Extension exceeds maximum allowed total size of {MAX_ARCHIVE_BYTES} bytes");
        }
    }
    let count = u32::try_from(files.len()).unwrap_or(u32::MAX);
    Ok((manifest, count, total_bytes))
}

fn detect_archive_strip_prefix<R: io::Read + io::Seek>(archive: &mut ZipArchive<R>) -> Result<Option<String>> {
    let mut has_root_manifest = false;
    let mut top_dirs: Option<String> = None;
    let mut single_top_dir = true;

    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        let raw_name = entry.name()?.replace('\\', "/");
        let trimmed = raw_name.trim_end_matches('/');
        if trimmed.is_empty() {
            continue;
        }
        if trimmed == "manifest.json" {
            has_root_manifest = true;
            break;
        }
        let first = trimmed.split('/').next().unwrap_or_default();
        if let Some(ref current) = top_dirs {
            if current != first {
                single_top_dir = false;
            }
        } else {
            top_dirs = Some(first.to_owned());
        }
    }

    if has_root_manifest || !single_top_dir {
        return Ok(None);
    }
    let Some(prefix) = top_dirs else {
        return Ok(None);
    };
    let candidate = format!("{prefix}/manifest.json");
    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        if entry.name()?.replace('\\', "/") == candidate {
            return Ok(Some(format!("{prefix}/")));
        }
    }
    Ok(None)
}

fn normalized_entry_rel_path(raw_name: &str, strip_prefix: Option<&str>) -> Result<Option<PathBuf>> {
    let normalized = raw_name.replace('\\', "/");
    let stripped = match strip_prefix {
        Some(prefix) => normalized.strip_prefix(prefix).unwrap_or(&normalized),
        None => normalized.as_str(),
    };
    if stripped.is_empty() || stripped.ends_with('/') {
        return Ok(None);
    }
    let rel = validate_relative_path(stripped)?;
    Ok(Some(rel))
}

fn is_zip_entry_symlink(unix_mode: Option<u32>, is_symlink: bool) -> bool {
    is_symlink || unix_mode.is_some_and(|mode| (mode & 0o170000) == 0o120000)
}

fn inspect_archive_source(archive_path: &Path) -> Result<(ExtensionManifest, u32, u64)> {
    let file = File::open(archive_path)
        .with_context(|| format!("Failed to open archive: {}", archive_path.display()))?;
    let mut archive = ZipArchive::new(file)?;
    let strip_prefix = detect_archive_strip_prefix(&mut archive)?;

    let mut file_count: usize = 0;
    let mut total_bytes: u64 = 0;
    let mut manifest_bytes: Option<Vec<u8>> = None;
    let mut present_files: Vec<PathBuf> = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if is_zip_entry_symlink(entry.unix_mode(), entry.is_symlink()) {
            bail!("Archive contains forbidden symlink entry");
        }
        if entry.enclosed_name().is_none() {
            bail!("Archive contains unsafe path traversal entry");
        }
        let raw_name = entry.name()?.into_owned();
        if entry.is_dir() {
            continue;
        }
        let Some(rel) = normalized_entry_rel_path(&raw_name, strip_prefix.as_deref())? else {
            continue;
        };
        file_count += 1;
        if file_count > MAX_ARCHIVE_FILES {
            bail!("Archive exceeds maximum file count ({MAX_ARCHIVE_FILES})");
        }
        let declared_size = entry.size();
        total_bytes = total_bytes.saturating_add(declared_size);
        if total_bytes > MAX_ARCHIVE_BYTES {
            bail!("Archive exceeds maximum uncompressed size ({MAX_ARCHIVE_BYTES} bytes)");
        }
        if rel == Path::new("manifest.json") {
            let mut buf = Vec::new();
            let limit = MAX_ARCHIVE_BYTES.min(1024 * 1024);
            (&mut entry).take(limit + 1).read_to_end(&mut buf)?;
            if buf.len() as u64 > limit {
                bail!("manifest.json is too large");
            }
            manifest_bytes = Some(buf);
        }
        present_files.push(rel);
    }

    let raw_manifest = manifest_bytes.ok_or_else(|| anyhow!("Archive is missing manifest.json"))?;
    let manifest: ExtensionManifest =
        serde_json::from_slice(&raw_manifest).context("Failed to parse manifest.json in archive")?;
    validate_manifest(&manifest, None)?;
    verify_manifest_files_in_list(&manifest, &present_files)?;

    let count = u32::try_from(file_count).unwrap_or(u32::MAX);
    Ok((manifest, count, total_bytes))
}

fn verify_manifest_files_in_list(manifest: &ExtensionManifest, files: &[PathBuf]) -> Result<()> {
    if let Some(page) = &manifest.contributions.page {
        let rel = validate_relative_path(&page.entry)?;
        if !files.contains(&rel) {
            bail!("Archive is missing declared page entry '{}'", page.entry);
        }
    }
    if let Some(card) = &manifest.contributions.home_card {
        let rel = validate_relative_path(&card.entry)?;
        if !files.contains(&rel) {
            bail!("Archive is missing declared homeCard entry '{}'", card.entry);
        }
    }
    if let Some(icon) = &manifest.icon {
        let rel = validate_relative_path(icon)?;
        if !files.contains(&rel) {
            bail!("Archive is missing declared icon '{}'", icon);
        }
    }
    Ok(())
}

fn extract_archive_to_dir(archive_path: &Path, target_dir: &Path) -> Result<()> {
    let file = File::open(archive_path)
        .with_context(|| format!("Failed to open archive: {}", archive_path.display()))?;
    let mut archive = ZipArchive::new(file)?;
    let strip_prefix = detect_archive_strip_prefix(&mut archive)?;

    let mut file_count: usize = 0;
    let mut total_bytes: u64 = 0;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if is_zip_entry_symlink(entry.unix_mode(), entry.is_symlink()) {
            bail!("Archive contains forbidden symlink entry");
        }
        if entry.enclosed_name().is_none() {
            bail!("Archive contains unsafe path traversal entry");
        }
        let raw_name = entry.name()?.into_owned();
        if entry.is_dir() {
            continue;
        }
        let Some(rel) = normalized_entry_rel_path(&raw_name, strip_prefix.as_deref())? else {
            continue;
        };
        file_count += 1;
        if file_count > MAX_ARCHIVE_FILES {
            bail!("Archive exceeds maximum file count ({MAX_ARCHIVE_FILES})");
        }

        let dest = target_dir.join(&rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        let remaining = MAX_ARCHIVE_BYTES.saturating_sub(total_bytes);
        let mut out = File::create(&dest)?;
        let copied = io::copy(&mut (&mut entry).take(remaining.saturating_add(1)), &mut out)?;
        total_bytes = total_bytes.saturating_add(copied);
        if total_bytes > MAX_ARCHIVE_BYTES {
            bail!("Archive exceeds maximum uncompressed size ({MAX_ARCHIVE_BYTES} bytes)");
        }
    }
    Ok(())
}

fn collect_exportable_files(root: &Path) -> Result<Vec<PathBuf>> {
    let mut out = Vec::new();
    walk_exportable_dir(root, root, &mut out)?;
    out.sort();
    Ok(out)
}

fn walk_exportable_dir(root: &Path, current: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    let mut entries: Vec<fs::DirEntry> = fs::read_dir(current)?.collect::<std::result::Result<Vec<_>, _>>()?;
    entries.sort_by_key(fs::DirEntry::file_name);

    for entry in entries {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') || name_str == "__MACOSX" {
            continue;
        }
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            walk_exportable_dir(root, &path, out)?;
        } else if meta.is_file() {
            if out.len() >= MAX_ARCHIVE_FILES {
                bail!("Extension exceeds maximum file count ({MAX_ARCHIVE_FILES})");
            }
            let rel = path.strip_prefix(root)?.to_path_buf();
            out.push(rel);
        }
    }
    Ok(())
}

fn write_zip_package(root: &Path, files: &[PathBuf], dest_path: &Path) -> Result<()> {
    let file = File::create(dest_path)?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut total_bytes: u64 = 0;

    for rel in files {
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        let mut src = File::open(root.join(rel))?;
        let size = src.metadata()?.len();
        total_bytes = total_bytes.saturating_add(size);
        if total_bytes > MAX_ARCHIVE_BYTES {
            bail!("Extension exceeds maximum export size ({MAX_ARCHIVE_BYTES} bytes)");
        }
        zip.start_file_with_options(options.name(rel_str.as_bytes()))?;
        io::copy(&mut src, &mut zip)?;
    }
    zip.finish()?;
    Ok(())
}

fn swap_staging_into_target(staging_dir: &Path, target_dir: &Path, packages_dir: &Path) -> Result<()> {
    let backup_dir = if target_dir.exists() {
        let backup = packages_dir.join(format!(".backup-{}", nanoid::nanoid!(8)));
        fs::rename(target_dir, &backup)?;
        Some(backup)
    } else {
        None
    };

    if let Err(err) = fs::rename(staging_dir, target_dir) {
        if let Some(backup) = backup_dir {
            let _ = fs::rename(&backup, target_dir);
        }
        return Err(err.into());
    }

    if let Some(backup) = backup_dir {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

fn atomic_replace_file(tmp_path: &Path, dest_path: &Path) -> Result<()> {
    if fs::rename(tmp_path, dest_path).is_ok() {
        return Ok(());
    }
    if dest_path.exists() {
        fs::remove_file(dest_path)?;
    }
    fs::rename(tmp_path, dest_path)?;
    Ok(())
}

fn compute_file_sha256(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0_u8; 8192];
    loop {
        let read = file.read(&mut buf)?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

pub fn handle_scale_ext_request(request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let method = request.method();
    if method != tauri::http::Method::GET && method != tauri::http::Method::HEAD {
        return plain_error_response(405, "Method Not Allowed");
    }

    let raw_path = request.uri().path();
    let trimmed = raw_path.trim_start_matches('/');
    let Some((raw_mod_id, raw_rel_path)) = trimmed.split_once('/') else {
        return plain_error_response(400, "Invalid extension asset URI");
    };
    let Ok(mod_id) = percent_decode_str(raw_mod_id).decode_utf8() else {
        return plain_error_response(400, "Invalid UTF-8 in extension id");
    };
    let Ok(rel_path) = percent_decode_str(raw_rel_path).decode_utf8() else {
        return plain_error_response(400, "Invalid UTF-8 in asset path");
    };

    let Ok(store) = ExtensionStore::default_store() else {
        return plain_error_response(500, "Extension store unavailable");
    };

    let asset_path = match store.resolve_extension_asset_path(&mod_id, &rel_path) {
        Ok(path) => path,
        Err(err) => {
            let msg = err.to_string();
            let status = if msg.contains("disabled") || msg.contains("escape") || msg.contains("forbidden") {
                403
            } else {
                404
            };
            return plain_error_response(status, &msg);
        }
    };

    let body = if method == tauri::http::Method::HEAD {
        Vec::new()
    } else {
        match fs::read(&asset_path) {
            Ok(bytes) => bytes,
            Err(_) => return plain_error_response(404, "Failed to read extension asset"),
        }
    };

    let mime = mime_type_for_path(&asset_path);
    let csp = build_scale_ext_csp(&mod_id);
    tauri::http::Response::builder()
        .status(200)
        .header("Content-Type", mime)
        .header("Content-Security-Policy", csp)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .header("Access-Control-Allow-Origin", "*")
        .body(body)
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

pub fn build_scale_ext_csp(mod_id: &str) -> String {
    #[cfg(windows)]
    let mod_scope = format!("http://scale-ext.localhost/{mod_id}/ https://scale-ext.localhost/{mod_id}/");
    #[cfg(not(windows))]
    let mod_scope = format!("scale-ext://localhost/{mod_id}/");

    format!(
        "default-src 'self' {mod_scope} 'unsafe-inline' data: blob:; \
         script-src 'self' {mod_scope} 'unsafe-inline'; \
         style-src 'self' {mod_scope} 'unsafe-inline'; \
         img-src 'self' {mod_scope} data: blob:; \
         font-src 'self' {mod_scope} data:; \
         connect-src 'none'; \
         object-src 'none'; \
         frame-ancestors 'self' http://tauri.localhost https://tauri.localhost tauri://localhost http://localhost:* http://127.0.0.1:*"
    )
}

fn plain_error_response(status: u16, message: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .body(message.as_bytes().to_vec())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

fn mime_type_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ExtensionContributions, ExtensionManifest, ExtensionPermission, ExtensionSource, ExtensionStore,
        HomeCardContribution, MAX_ARCHIVE_FILES, MAX_STORAGE_BYTES, PageContribution, build_scale_ext_csp,
        validate_manifest, validate_mod_id, validate_relative_path,
    };
    use anyhow::Result;
    use std::fs::{self, File};
    use std::io::Write as _;
    use std::path::{Path, PathBuf};
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    struct TempDirGuard {
        path: PathBuf,
    }

    impl TempDirGuard {
        fn new(label: &str) -> Result<Self> {
            let dir = std::env::temp_dir().join(format!("scale-ext-test-{label}-{}", nanoid::nanoid!(8)));
            fs::create_dir_all(&dir)?;
            Ok(Self { path: dir })
        }

        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn sample_manifest(id: &str) -> ExtensionManifest {
        ExtensionManifest {
            schema_version: 1,
            id: id.to_owned(),
            name: "Demo Mod".to_owned(),
            name_zh: Some("演示扩展".to_owned()),
            version: "1.0.0".to_owned(),
            author: "Scale Team".to_owned(),
            description: "Test description".to_owned(),
            description_zh: Some("测试说明".to_owned()),
            min_scale_version: Some("1.2.0".to_owned()),
            icon: Some("icon.svg".to_owned()),
            permissions: vec![
                ExtensionPermission::RuntimeRead,
                ExtensionPermission::MihomoRead,
                ExtensionPermission::Storage,
            ],
            contributions: ExtensionContributions {
                page: Some(PageContribution {
                    entry: "index.html".to_owned(),
                    title: "Demo".to_owned(),
                    title_zh: Some("演示".to_owned()),
                }),
                home_card: Some(HomeCardContribution {
                    entry: "card.html".to_owned(),
                    title: "Card".to_owned(),
                    title_zh: Some("卡片".to_owned()),
                    height: Some(196),
                    cols: Some(6),
                }),
            },
        }
    }

    fn create_zip(path: &Path, entries: &[(&str, &[u8])]) -> Result<()> {
        let file = File::create(path)?;
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, content) in entries {
            zip.start_file_with_options(opts.name(name.as_bytes()))?;
            zip.write_all(content)?;
        }
        zip.finish()?;
        Ok(())
    }

    fn create_valid_demo_zip(path: &Path, id: &str) -> Result<()> {
        let manifest_json = serde_json::to_vec_pretty(&sample_manifest(id))?;
        create_zip(
            path,
            &[
                ("manifest.json", &manifest_json),
                ("index.html", b"<!doctype html><h1>Page</h1>"),
                ("card.html", b"<!doctype html><div>Card</div>"),
                ("icon.svg", b"<svg viewBox=\"0 0 24 24\"></svg>"),
            ],
        )
    }

    #[test]
    fn validates_mod_ids_strictly() {
        assert!(validate_mod_id("scale-starter-demo").is_ok());
        assert!(validate_mod_id("a1_b2-c3").is_ok());
        assert!(validate_mod_id("a").is_err());
        assert!(validate_mod_id("BadUpper").is_err());
        assert!(validate_mod_id("-leading-dash").is_err());
        assert!(validate_mod_id("../escape").is_err());
        assert!(validate_mod_id("a/b").is_err());
        assert!(validate_mod_id(&"a".repeat(65)).is_err());
    }

    #[test]
    fn validates_manifest_and_relative_paths() {
        let valid = sample_manifest("valid-mod");
        assert!(validate_manifest(&valid, None).is_ok());

        let mut bad_schema = valid.clone();
        bad_schema.schema_version = 2;
        assert!(validate_manifest(&bad_schema, None).is_err());

        let mut no_contrib = valid.clone();
        no_contrib.contributions.page = None;
        no_contrib.contributions.home_card = None;
        assert!(validate_manifest(&no_contrib, None).is_err());

        let mut traversal = valid;
        traversal.icon = Some("../secret.svg".to_owned());
        assert!(validate_manifest(&traversal, None).is_err());

        assert!(validate_relative_path("assets/app.js").is_ok());
        assert!(validate_relative_path("/etc/passwd").is_err());
        assert!(validate_relative_path("..\\evil.js").is_err());
        assert!(validate_relative_path("C:\\evil.js").is_err());
    }

    #[test]
    fn rejects_zip_slip_archive() -> Result<()> {
        let tmp = TempDirGuard::new("zip-slip")?;
        let store = ExtensionStore::new(tmp.path().join("ext"));
        let bad_zip = tmp.path().join("evil.cvsmod");
        let manifest_json = serde_json::to_vec(&sample_manifest("evil-mod"))?;
        create_zip(
            &bad_zip,
            &[
                ("manifest.json", &manifest_json),
                ("index.html", b"ok"),
                ("card.html", b"ok"),
                ("icon.svg", b"<svg/>"),
                ("../escaped.txt", b"boom"),
            ],
        )?;

        assert!(store.inspect_source(&bad_zip).is_err());
        assert!(
            store
                .install_package_with_source(&bad_zip, ExtensionSource::Package)
                .is_err()
        );
        assert!(!tmp.path().join("ext").join("escaped.txt").exists());
        Ok(())
    }

    #[test]
    fn rejects_zip_exceeding_file_count_or_size() -> Result<()> {
        let tmp = TempDirGuard::new("zip-limits")?;
        let store = ExtensionStore::new(tmp.path().join("ext"));

        let many_zip = tmp.path().join("too-many.cvsmod");
        let manifest_json = serde_json::to_vec(&sample_manifest("many-mod"))?;
        let file = File::create(&many_zip)?;
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file_with_options(opts.name(b"manifest.json"))?;
        zip.write_all(&manifest_json)?;
        zip.start_file_with_options(opts.name(b"index.html"))?;
        zip.write_all(b"hi")?;
        zip.start_file_with_options(opts.name(b"card.html"))?;
        zip.write_all(b"hi")?;
        zip.start_file_with_options(opts.name(b"icon.svg"))?;
        zip.write_all(b"<svg/>")?;
        for idx in 0..=MAX_ARCHIVE_FILES {
            let name = format!("f{idx}.txt");
            zip.start_file_with_options(opts.name(name.as_bytes()))?;
            zip.write_all(b"x")?;
        }
        zip.finish()?;

        assert!(store.inspect_source(&many_zip).is_err());
        assert!(
            store
                .install_package_with_source(&many_zip, ExtensionSource::Package)
                .is_err()
        );

        // Highly compressible >20 MiB zip bomb test
        let bomb_zip = tmp.path().join("bomb.cvsmod");
        let file = File::create(&bomb_zip)?;
        let mut zip = ZipWriter::new(file);
        let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file_with_options(deflated.name(b"manifest.json"))?;
        zip.write_all(&manifest_json)?;
        zip.start_file_with_options(deflated.name(b"index.html"))?;
        zip.write_all(b"hi")?;
        zip.start_file_with_options(deflated.name(b"card.html"))?;
        zip.write_all(b"hi")?;
        zip.start_file_with_options(deflated.name(b"icon.svg"))?;
        zip.write_all(b"<svg/>")?;
        zip.start_file_with_options(deflated.name(b"zeros.bin"))?;
        let chunk = vec![0_u8; 1024 * 1024];
        for _ in 0..21 {
            zip.write_all(&chunk)?;
        }
        zip.finish()?;

        assert!(store.inspect_source(&bomb_zip).is_err());
        assert!(
            store
                .install_package_with_source(&bomb_zip, ExtensionSource::Package)
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn enforces_asset_path_traversal_and_disabled_icon_only_policy() -> Result<()> {
        let tmp = TempDirGuard::new("assets")?;
        let store = ExtensionStore::new(tmp.path().join("ext"));
        let pkg = tmp.path().join("demo.cvsmod");
        create_valid_demo_zip(&pkg, "demo-mod")?;

        let installed = store.install_package_with_source(&pkg, ExtensionSource::Package)?;
        assert!(installed.enabled);
        assert!(store.resolve_extension_asset_path("demo-mod", "index.html").is_ok());
        assert!(store.resolve_extension_asset_path("demo-mod", "icon.svg").is_ok());
        assert!(store.resolve_extension_asset_path("demo-mod", "../registry.json").is_err());

        store.set_enabled("demo-mod", false)?;
        assert!(store.resolve_extension_asset_path("demo-mod", "icon.svg").is_ok());
        assert!(store.resolve_extension_asset_path("demo-mod", "index.html").is_err());
        assert!(store.get_entry_url("demo-mod", "page").is_err());
        Ok(())
    }

    #[test]
    fn supports_kv_storage_crud_and_enforces_quota() -> Result<()> {
        let tmp = TempDirGuard::new("storage")?;
        let store = ExtensionStore::new(tmp.path().join("ext"));
        let pkg = tmp.path().join("demo.cvsmod");
        create_valid_demo_zip(&pkg, "kv-mod")?;
        store.install_package_with_source(&pkg, ExtensionSource::Package)?;

        assert_eq!(store.storage_keys("kv-mod")?, Vec::<String>::new());
        store.storage_set("kv-mod", "notes", serde_json::json!(["hello", "scale"]))?;
        assert_eq!(
            store.storage_get("kv-mod", "notes")?,
            Some(serde_json::json!(["hello", "scale"]))
        );
        assert_eq!(store.storage_keys("kv-mod")?, vec!["notes".to_owned()]);

        let oversized = "x".repeat(MAX_STORAGE_BYTES + 128);
        assert!(
            store
                .storage_set("kv-mod", "huge", serde_json::Value::String(oversized))
                .is_err()
        );

        assert!(store.storage_delete("kv-mod", "notes")?);
        assert!(!store.storage_delete("kv-mod", "notes")?);
        assert_eq!(store.storage_get("kv-mod", "notes")?, None);
        Ok(())
    }

    #[test]
    fn supports_export_and_reimport_roundtrip() -> Result<()> {
        let tmp = TempDirGuard::new("roundtrip")?;
        let store = ExtensionStore::new(tmp.path().join("ext"));
        let local_dir = tmp.path().join("local-src");
        fs::create_dir_all(&local_dir)?;
        fs::write(
            local_dir.join("manifest.json"),
            serde_json::to_vec_pretty(&sample_manifest("roundtrip-mod"))?,
        )?;
        fs::write(local_dir.join("index.html"), b"<h1>Hello</h1>")?;
        fs::write(local_dir.join("card.html"), b"<div>Card</div>")?;
        fs::write(local_dir.join("icon.svg"), b"<svg/>")?;

        let installed = store.install_local_dir(&local_dir)?;
        assert_eq!(installed.revision, 1);

        let reloaded = store.reload_local("roundtrip-mod")?;
        assert_eq!(reloaded.revision, 2);

        let exported = tmp.path().join("roundtrip-mod.cvsmod");
        store.export_package("roundtrip-mod", &exported)?;
        assert!(exported.is_file());

        store.uninstall("roundtrip-mod", true)?;
        assert!(store.list()?.is_empty());

        let preview = store.inspect_source(&exported)?;
        assert_eq!(preview.manifest.id, "roundtrip-mod");
        assert!(!preview.already_installed);
        assert_eq!(preview.file_count, 4);

        let reimported = store.install_package_with_source(&exported, ExtensionSource::Package)?;
        assert_eq!(reimported.id, "roundtrip-mod");
        assert_eq!(reimported.source, ExtensionSource::Package);
        assert!(reimported.sha256.is_some());
        Ok(())
    }

    #[test]
    fn enforces_permissions_and_supports_single_folder_wrapped_zip() -> Result<()> {
        let tmp = TempDirGuard::new("perms-wrapped")?;
        let store = ExtensionStore::new(tmp.path().join("ext"));

        let mut manifest = sample_manifest("wrapped-mod");
        manifest.permissions = vec![ExtensionPermission::RuntimeRead];
        let manifest_json = serde_json::to_vec(&manifest)?;

        let wrapped_zip = tmp.path().join("wrapped.zip");
        create_zip(
            &wrapped_zip,
            &[
                ("wrapped-mod-folder/manifest.json", &manifest_json),
                ("wrapped-mod-folder/index.html", b"<h1>Wrapped</h1>"),
                ("wrapped-mod-folder/card.html", b"<div>Card</div>"),
                ("wrapped-mod-folder/icon.svg", b"<svg/>"),
            ],
        )?;

        let installed = store.install_package_with_source(&wrapped_zip, ExtensionSource::Package)?;
        assert_eq!(installed.id, "wrapped-mod");
        assert!(
            store
                .require_permission("wrapped-mod", ExtensionPermission::RuntimeRead)
                .is_ok()
        );
        assert!(
            store
                .require_permission("wrapped-mod", ExtensionPermission::MihomoRead)
                .is_err()
        );
        assert!(store.storage_get("wrapped-mod", "k").is_err());

        store.set_enabled("wrapped-mod", false)?;
        assert!(
            store
                .require_permission("wrapped-mod", ExtensionPermission::RuntimeRead)
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn builds_mod_scoped_csp_compatible_with_opaque_sandbox_origin() {
        let csp = build_scale_ext_csp("scale-starter-demo");
        #[cfg(windows)]
        {
            assert!(csp.contains("http://scale-ext.localhost/scale-starter-demo/"));
            assert!(csp.contains("https://scale-ext.localhost/scale-starter-demo/"));
        }
        #[cfg(not(windows))]
        {
            assert!(csp.contains("scale-ext://localhost/scale-starter-demo/"));
        }
        assert!(csp.contains("script-src 'self'"));
        assert!(csp.contains("'unsafe-inline'"));
        assert!(csp.contains("connect-src 'none'"));
        assert!(csp.contains("object-src 'none'"));
        assert!(csp.contains("http://127.0.0.1:*"));

        // Verify legacy registry entries with kind="builtin" deserialize cleanly as Package
        let legacy: Result<ExtensionSource, _> = serde_json::from_str(r#"{"kind":"builtin"}"#);
        assert_eq!(legacy.ok(), Some(ExtensionSource::Package));
    }
}
