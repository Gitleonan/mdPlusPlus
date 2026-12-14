use notify_debouncer_mini::{new_debouncer, DebouncedEvent};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// 已登记文件与已成功监听的父目录。
///
/// `files` 用规范化 key 映射回前端原始路径；同一文件会写入多条 key
/// （原始路径、canonicalize 结果、macOS `/tmp`↔`/private/tmp` 变体），
/// 这样 notify 给出任一形态都能命中。
/// `watched_dirs` **只**在 `watcher.watch(...)` 返回 `Ok` 时写入，
/// 瞬时失败的目录下次 `watch_files` 会再试。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WatchedRegistry {
    pub files: HashMap<String, Vec<String>>,
    pub watched_dirs: HashMap<String, PathBuf>,
}

impl WatchedRegistry {
    /// 仅在 watch 成功时记录目录，失败则保持缺席以便下次重试。
    pub fn record_dir_watch(&mut self, key: String, dir: PathBuf, succeeded: bool) {
        if succeeded {
            self.watched_dirs.insert(key, dir);
        }
    }
}

/// 全局 watcher 状态，保活防止被 drop。
pub struct WatcherState {
    pub watcher: Mutex<Option<notify_debouncer_mini::Debouncer<notify::RecommendedWatcher>>>,
    pub registry: Arc<Mutex<WatchedRegistry>>,
}

impl WatcherState {
    pub fn new() -> Self {
        Self {
            watcher: Mutex::new(None),
            registry: Arc::new(Mutex::new(WatchedRegistry::default())),
        }
    }
}

/// Windows：小写、反斜杠、去掉 `\\?\` / `\??\` 前缀；其它平台保持原样。
fn path_key(path: &str) -> String {
    if cfg!(windows) {
        path.trim_start_matches(r"\\?\")
            .trim_start_matches(r"\??\")
            .replace('/', "\\")
            .to_lowercase()
    } else {
        path.to_string()
    }
}

/// macOS `/tmp`↔`/private/tmp`、`/var`↔`/private/var` 互为符号链接。
fn macos_private_variants(path: &str) -> Vec<String> {
    let pairs = [
        ("/tmp", "/private/tmp"),
        ("/private/tmp", "/tmp"),
        ("/var", "/private/var"),
        ("/private/var", "/var"),
    ];
    let mut out = Vec::new();
    for (from, to) in pairs {
        if path == from {
            out.push(to.to_string());
        } else if let Some(rest) = path.strip_prefix(from) {
            if rest.starts_with('/') {
                out.push(format!("{to}{rest}"));
            }
        }
    }
    out
}

/// 一个登记路径对应的全部查找 key（原始 + canonicalize + macOS 变体）。
fn file_keys(path: &str) -> Vec<String> {
    let mut keys = Vec::new();
    let push = |keys: &mut Vec<String>, key: String| {
        if !keys.contains(&key) {
            keys.push(key);
        }
    };
    push(&mut keys, path_key(path));
    if let Ok(canon) = fs::canonicalize(path) {
        push(&mut keys, path_key(&canon.to_string_lossy()));
    }
    if cfg!(target_os = "macos") {
        for variant in macos_private_variants(&path_key(path)) {
            push(&mut keys, variant.clone());
            if let Ok(canon) = fs::canonicalize(&variant) {
                push(&mut keys, path_key(&canon.to_string_lossy()));
            }
        }
    }
    keys
}

fn register_file(files: &mut HashMap<String, Vec<String>>, original: &str) {
    for key in file_keys(original) {
        let aliases = files.entry(key).or_default();
        if !aliases.iter().any(|existing| existing == original) {
            aliases.push(original.to_string());
        }
    }
}

/// 准备监听的父目录：同时覆盖原始路径父目录与符号链接真实目标的父目录。
/// 这样原子保存沿符号链接在目标目录 rename 时也能被监听到。
fn desired_parent_dirs(file_path: &str) -> Vec<(String, PathBuf)> {
    let mut dirs = Vec::new();
    let mut push_parent = |p: &Path| {
        let Some(parent) = p.parent() else {
            return;
        };
        if parent.as_os_str().is_empty() {
            return;
        }
        let watch_path = fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
        let key = path_key(&watch_path.to_string_lossy());
        if !dirs.iter().any(|(existing_key, _)| existing_key == &key) {
            dirs.push((key, watch_path));
        }
    };
    push_parent(Path::new(file_path));
    if let Ok(canon_file) = fs::canonicalize(file_path) {
        push_parent(&canon_file);
    }
    dirs
}

/// 纯函数：把防抖事件路径映射到已登记文件，丢掉未监听的兄弟文件，去重后排序返回原始路径。
///
/// macOS FSEvents 有时只给出父目录而不是具体文件；此时回退为该目录下全部已登记文件
/// （未登记的兄弟文件仍然不会出现）。
pub(crate) fn filter_changed_paths<I>(events: I, registry: &WatchedRegistry) -> Vec<String>
where
    I: IntoIterator<Item = PathBuf>,
{
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let push = |seen: &mut HashSet<String>, out: &mut Vec<String>, matched: String| {
        if seen.insert(matched.clone()) {
            out.push(matched);
        }
    };
    for event_path in events {
        let direct = match_registered_files(&event_path, registry);
        if !direct.is_empty() {
            for matched in direct {
                push(&mut seen, &mut out, matched);
            }
            continue;
        }
        for matched in files_in_watched_dir(&event_path, registry) {
            push(&mut seen, &mut out, matched);
        }
    }
    out.sort();
    out
}

fn match_registered_files(event_path: &Path, registry: &WatchedRegistry) -> Vec<String> {
    let raw = event_path.to_string_lossy();
    let mut out = Vec::new();
    for key in file_keys(&raw) {
        if let Some(aliases) = registry.files.get(&key) {
            for orig in aliases {
                if !out.contains(orig) {
                    out.push(orig.clone());
                }
            }
        }
    }
    out
}

/// 事件落在已成功 watch 的父目录上时，返回该目录下全部已登记文件的原始路径。
fn files_in_watched_dir(event_path: &Path, registry: &WatchedRegistry) -> Vec<String> {
    let event_keys: HashSet<String> = file_keys(&event_path.to_string_lossy())
        .into_iter()
        .collect();
    let is_watched_dir = event_keys
        .iter()
        .any(|k| registry.watched_dirs.contains_key(k));
    if !is_watched_dir {
        return Vec::new();
    }
    let mut originals = Vec::new();
    let mut seen = HashSet::new();
    for aliases in registry.files.values() {
        for original in aliases {
            if !seen.insert(original.clone()) {
                continue;
            }
            let parent_matches = desired_parent_dirs(original)
                .into_iter()
                .flat_map(|(_, dir)| file_keys(&dir.to_string_lossy()))
                .any(|k| event_keys.contains(&k));
            if parent_matches {
                originals.push(original.clone());
            }
        }
    }
    originals
}

/// 前端调用：增量同步监听的文件路径列表。
/// 监听每个文件的**父目录**（`NonRecursive`），才能看见编辑器/AI 助手的 temp+rename 原子保存。
/// 防抖 300ms，避免频繁保存导致连续刷新。传入空数组则停止所有监听。
#[tauri::command]
pub async fn watch_files(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
    let state = app.state::<WatcherState>();
    let registry_arc = Arc::clone(&state.registry);

    let mut next_files: HashMap<String, Vec<String>> = HashMap::new();
    for path in &paths {
        register_file(&mut next_files, path);
    }

    let mut desired_dirs: HashMap<String, PathBuf> = HashMap::new();
    for path in &paths {
        for (key, dir) in desired_parent_dirs(path) {
            desired_dirs.insert(key, dir);
        }
    }

    let mut watcher_guard = state.watcher.lock().unwrap_or_else(|p| p.into_inner());
    if watcher_guard.is_none() && !desired_dirs.is_empty() {
        let app_handle = app.clone();
        let registry_cb = Arc::clone(&registry_arc);
        let debouncer = new_debouncer(
            Duration::from_millis(300),
            move |res: Result<Vec<DebouncedEvent>, _>| {
                if let Ok(events) = res {
                    let guard = registry_cb.lock().unwrap_or_else(|p| p.into_inner());
                    let changed = filter_changed_paths(events.into_iter().map(|e| e.path), &guard);
                    drop(guard);
                    if !changed.is_empty() {
                        let _ = app_handle.emit("file-changed", &changed);
                    }
                }
            },
        )
        .map_err(|e| e.to_string())?;
        *watcher_guard = Some(debouncer);
    }

    {
        let mut registry = registry_arc.lock().unwrap_or_else(|p| p.into_inner());

        if let Some(debouncer) = watcher_guard.as_mut() {
            let removed: Vec<(String, PathBuf)> = registry
                .watched_dirs
                .iter()
                .filter(|(k, _)| !desired_dirs.contains_key(*k))
                .map(|(k, p)| (k.clone(), p.clone()))
                .collect();
            for (key, path) in removed {
                let _ = debouncer.watcher().unwatch(path.as_path());
                registry.watched_dirs.remove(&key);
            }

            for (key, dir) in &desired_dirs {
                if registry.watched_dirs.contains_key(key) {
                    continue;
                }
                let ok = debouncer
                    .watcher()
                    .watch(dir.as_path(), notify::RecursiveMode::NonRecursive)
                    .is_ok();
                registry.record_dir_watch(key.clone(), dir.clone(), ok);
            }
        }

        registry.files = next_files;
        if registry.files.is_empty() {
            registry.watched_dirs.clear();
            *watcher_guard = None;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Instant, SystemTime, UNIX_EPOCH};

    fn sample_path() -> &'static str {
        if cfg!(windows) {
            r"C:\Docs\Note.md"
        } else {
            "/docs/Note.md"
        }
    }

    fn registry_with(paths: &[&str]) -> WatchedRegistry {
        let mut registry = WatchedRegistry::default();
        for path in paths {
            register_file(&mut registry.files, path);
        }
        registry
    }

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mdpp-watch-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn watched_map_keeps_the_original_path_as_its_value() {
        let path = sample_path();
        let registry = registry_with(&[path]);
        assert_eq!(
            registry.files.get(&path_key(path)),
            Some(&vec![path.to_string()])
        );
    }

    #[test]
    fn filter_deduplicates_and_returns_original_path() {
        let path = sample_path();
        let registry = registry_with(&[path]);
        let out = filter_changed_paths(vec![PathBuf::from(path), PathBuf::from(path)], &registry);
        assert_eq!(out, vec![path.to_string()]);
    }

    #[test]
    fn filter_ignores_unwatched_siblings() {
        let watched = if cfg!(windows) {
            r"C:\dir\note.md"
        } else {
            "/dir/note.md"
        };
        let sibling = if cfg!(windows) {
            r"C:\dir\other.txt"
        } else {
            "/dir/other.txt"
        };
        let registry = registry_with(&[watched]);
        assert!(filter_changed_paths(vec![PathBuf::from(sibling)], &registry).is_empty());
        let out = filter_changed_paths(
            vec![
                PathBuf::from(watched),
                PathBuf::from(sibling),
                PathBuf::from(watched),
            ],
            &registry,
        );
        assert_eq!(out, vec![watched.to_string()]);
    }

    #[cfg(windows)]
    #[test]
    fn windows_path_keys_deduplicate_case_slash_and_verbatim() {
        assert_eq!(path_key("C:/Docs/Note.md"), path_key(r"C:\docs\NOTE.MD"));
        assert_eq!(
            path_key(r"\\?\C:\Docs\Note.md"),
            path_key(r"C:\docs\note.md")
        );
        let orig = r"C:\Docs\Note.md";
        let registry = registry_with(&[orig]);
        let out = filter_changed_paths(vec![PathBuf::from(r"C:/docs/NOTE.MD")], &registry);
        assert_eq!(out, vec![orig.to_string()]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_tmp_and_var_private_prefixes_normalize() {
        let registry = registry_with(&["/tmp/note.md"]);
        let out = filter_changed_paths(vec![PathBuf::from("/private/tmp/note.md")], &registry);
        assert_eq!(out, vec!["/tmp/note.md".to_string()]);

        let registry = registry_with(&["/var/folders/xx/note.md"]);
        let out = filter_changed_paths(
            vec![PathBuf::from("/private/var/folders/xx/note.md")],
            &registry,
        );
        assert_eq!(out, vec!["/var/folders/xx/note.md".to_string()]);
    }

    #[test]
    fn failed_watch_is_not_recorded_so_later_sync_can_retry() {
        let mut registry = WatchedRegistry::default();
        let key = "/dir".to_string();
        let dir = PathBuf::from("/dir");
        registry.record_dir_watch(key.clone(), dir.clone(), false);
        assert!(
            !registry.watched_dirs.contains_key(&key),
            "失败的 watch 不得写入 watched_dirs，否则下次无法重试"
        );
        registry.record_dir_watch(key.clone(), dir, true);
        assert!(registry.watched_dirs.contains_key(&key));
    }

    #[test]
    fn parent_dir_watch_detects_atomic_temp_rename() {
        use notify::{Config, RecommendedWatcher, RecursiveMode, Watcher};
        use std::sync::mpsc;

        let dir = temp_dir();
        let note = dir.join("note.md");
        fs::write(&note, b"v1").unwrap();
        let original = note.to_string_lossy().to_string();
        let mut registry = registry_with(&[&original]);
        for (key, dir_path) in desired_parent_dirs(&original) {
            registry.record_dir_watch(key, dir_path, true);
        }

        let (tx, rx) = mpsc::channel();
        let mut watcher = RecommendedWatcher::new(tx, Config::default()).unwrap();
        watcher.watch(&dir, RecursiveMode::NonRecursive).unwrap();

        let tmp = dir.join(".note.md.tmp");
        fs::write(&tmp, b"v2").unwrap();
        fs::rename(&tmp, &note).unwrap();

        let mut event_paths = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(Ok(event)) => event_paths.extend(event.paths),
                Ok(Err(_)) => {}
                Err(_) => {}
            }
            let filtered = filter_changed_paths(event_paths.clone(), &registry);
            if filtered == vec![original.clone()] {
                return;
            }
        }

        let filtered = filter_changed_paths(event_paths.clone(), &registry);
        assert_eq!(
            filtered,
            vec![original.clone()],
            "atomic temp+rename should surface the registered path; raw events={event_paths:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlink_watches_both_link_and_target_parent_directories() {
        use std::os::unix::fs::symlink;
        let root = temp_dir();
        let link_dir = root.join("links");
        let target_dir = root.join("targets");
        fs::create_dir_all(&link_dir).unwrap();
        fs::create_dir_all(&target_dir).unwrap();

        let real_file = target_dir.join("real.md");
        fs::write(&real_file, b"v1").unwrap();
        let link_file = link_dir.join("alias.md");
        symlink(&real_file, &link_file).unwrap();

        let link_str = link_file.to_string_lossy().to_string();
        let dirs = desired_parent_dirs(&link_str);
        let canon_target_dir = fs::canonicalize(&target_dir).unwrap();
        let canon_link_dir = fs::canonicalize(&link_dir).unwrap();
        assert!(dirs.iter().any(|(_, d)| d == &canon_target_dir));
        assert!(dirs.iter().any(|(_, d)| d == &canon_link_dir));

        let registry = registry_with(&[&link_str]);
        let out = filter_changed_paths(vec![real_file], &registry);
        assert_eq!(out, vec![link_str]);
    }
}
