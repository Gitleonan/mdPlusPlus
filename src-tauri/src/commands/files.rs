use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::Manager;

/// 同一进程内临时文件序号，避免并发 `atomic_write` 撞名。
static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);
/// 序列化首次遗留主题迁移，防止并发启动时竞态覆写。
static MIGRATE_LOCK: Mutex<()> = Mutex::new(());

/// 启动时传入的 .md/.markdown 文件暂存区。
///
/// 前端挂载后会调用 get_startup_files 主动拉取，于是同一个事件源存在两种时序：
/// 前端尚未就绪时文件先暂存（挂载后拉取），前端已就绪时不再暂存、由调用方直接 emit。
/// 暂存判断与取走共用同一把锁，避免"取走之后写入"的文件丢失。
pub struct StartupFiles(Mutex<StartupFilesInner>);

struct StartupFilesInner {
    files: Vec<String>,
    /// 前端是否已经拉取过（拉取即视为已挂载就绪，此后事件可直达）
    frontend_ready: bool,
}

impl StartupFiles {
    pub fn new(files: Vec<String>) -> Self {
        Self(Mutex::new(StartupFilesInner {
            files,
            frontend_ready: false,
        }))
    }

    /// 前端就绪前到达的文件先暂存。
    /// 返回 true 表示前端已就绪（调用方应直接 emit 事件）；false 表示已暂存，等挂载后拉取。
    pub fn stash(&self, files: &[String]) -> bool {
        let mut inner = self.lock();
        if inner.frontend_ready {
            return true;
        }
        inner.files.extend(files.iter().cloned());
        false
    }

    /// 取走全部暂存文件并标记前端已就绪（一次性消费）
    pub fn take(&self) -> Vec<String> {
        let mut inner = self.lock();
        inner.frontend_ready = true;
        std::mem::take(&mut inner.files)
    }

    /// 锁中毒（持锁时 panic）不影响本结构的数据一致性，直接取回内部值
    fn lock(&self) -> std::sync::MutexGuard<'_, StartupFilesInner> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// 读取文件文本内容
#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("读取文件失败: {}", e))
}

/// 拉取并清空启动时暂存的文件列表（一次性消费），并标记前端已就绪
#[tauri::command]
pub fn get_startup_files(state: tauri::State<'_, StartupFiles>) -> Vec<String> {
    state.take()
}

/// 写入文件文本内容（同目录临时文件 + `sync_all` + 原子 rename）。
#[tauri::command]
pub async fn write_text_file(path: String, content: String) -> Result<(), String> {
    atomic_write(Path::new(&path), content.as_bytes()).map_err(|e| format!("写入文件失败: {}", e))
}

/// 列出自定义主题目录下的 CSS 文件
#[tauri::command]
pub async fn list_custom_themes(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let dir = get_themes_dir(&app)?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("创建主题目录失败: {}", e))?;
    }
    let entries = fs::read_dir(&dir).map_err(|e| format!("读取主题目录失败: {}", e))?;
    let mut names = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if resolve_theme_path(&dir, &name).is_ok() {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

/// 保存自定义主题 CSS
#[tauri::command]
pub async fn save_custom_theme(
    app: tauri::AppHandle,
    name: String,
    css: String,
) -> Result<(), String> {
    let dir = get_themes_dir(&app)?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("创建主题目录失败: {}", e))?;
    }
    let path = resolve_theme_path(&dir, &name)?;
    atomic_write(&path, css.as_bytes()).map_err(|e| format!("保存主题失败: {}", e))
}

/// 读取自定义主题 CSS
#[tauri::command]
pub async fn read_custom_theme(app: tauri::AppHandle, name: String) -> Result<String, String> {
    let dir = get_themes_dir(&app)?;
    let path = resolve_theme_path(&dir, &name)?;
    fs::read_to_string(&path).map_err(|e| format!("读取主题失败: {}", e))
}

/// 删除自定义主题
#[tauri::command]
pub async fn delete_custom_theme(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let dir = get_themes_dir(&app)?;
    let path = resolve_theme_path(&dir, &name)?;
    fs::remove_file(&path).map_err(|e| format!("删除主题失败: {}", e))
}

/// 获取应用数据目录路径，前端可在此写入缓存文件
#[tauri::command]
pub async fn get_app_data_dir(app: tauri::AppHandle) -> Result<String, String> {
    app.path()
        .app_data_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| format!("获取数据目录失败: {}", e))
}

/// 原子写入：同目录唯一临时文件 → 写满 + `sync_all` → rename 覆盖目标。
///
/// 步骤：
/// 1. 若 `path` 本身是符号链接，canonicalize 到真实文件，避免把链接替换成普通文件。
/// 2. 在同一父目录创建短随机名 `.mdpp.{pid}.{seq}.tmp`（不拼接原文件名，避免长文件名触发 ENAMETOOLONG）。
/// 3. Unix 创建时即用 `0600` 权限防私有文件泄露，写入前/同步前恢复原文件权限并在失败时中止。
/// 4. 写入全部字节并 `sync_all`，随后原子 rename 到目标（Windows 对共享瞬时错误重试 3 次）。
/// 5. 任一失败都删除本次创建的临时文件，原文件保持不动。
pub(crate) fn atomic_write(path: &Path, content: &[u8]) -> Result<(), String> {
    let target = resolve_write_target(path)?;
    let parent = target
        .parent()
        .ok_or_else(|| "路径没有父目录".to_string())?;
    if !parent.as_os_str().is_empty() && !parent.exists() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
    }

    if target.file_name().is_none() {
        return Err("路径没有文件名".to_string());
    }
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(".mdpp.{}.{}.tmp", std::process::id(), seq);
    let tmp_path = if parent.as_os_str().is_empty() {
        PathBuf::from(tmp_name)
    } else {
        parent.join(tmp_name)
    };

    #[cfg(unix)]
    let existing_mode = existing_unix_mode(&target)?;

    let mut created_tmp = false;
    let result = (|| {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(&tmp_path)
            .map_err(|e| format!("创建临时文件失败: {}", e))?;
        created_tmp = true;
        file.write_all(content)
            .map_err(|e| format!("写入临时文件失败: {}", e))?;
        #[cfg(unix)]
        if let Some(mode) = existing_mode {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(mode))
                .map_err(|e| format!("设置临时文件权限失败: {}", e))?;
        }
        file.sync_all()
            .map_err(|e| format!("同步临时文件失败: {}", e))?;
        drop(file);

        rename_with_retry(&tmp_path, &target)
    })();

    if result.is_err() && created_tmp {
        let _ = fs::remove_file(&tmp_path);
    }
    result
}

/// 目标是符号链接时解析到真实路径；其它情况按原路径写入。
fn resolve_write_target(path: &Path) -> Result<PathBuf, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            fs::canonicalize(path).map_err(|e| format!("解析符号链接失败: {}", e))
        }
        _ => Ok(path.to_path_buf()),
    }
}

/// Unix：读取已有目标文件的权限位；文件不存在时返回 Ok(None)。
#[cfg(unix)]
fn existing_unix_mode(target: &Path) -> Result<Option<u32>, String> {
    use std::os::unix::fs::PermissionsExt;
    match fs::metadata(target) {
        Ok(meta) => Ok(Some(meta.permissions().mode())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取原文件权限失败: {}", e)),
    }
}

/// 原子 rename。Windows 上对杀毒/索引器造成的瞬时共享冲突做短退避重试。
fn rename_with_retry(from: &Path, to: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut last_err = None;
        for attempt in 0..3 {
            match fs::rename(from, to) {
                Ok(()) => return Ok(()),
                Err(e) if is_transient_windows_rename_error(&e) && attempt < 2 => {
                    last_err = Some(e);
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                Err(e) => return Err(format!("重命名失败: {}", e)),
            }
        }
        Err(format!(
            "重命名失败: {}",
            last_err
                .map(|e| e.to_string())
                .unwrap_or_else(|| "未知错误".to_string())
        ))
    }
    #[cfg(not(windows))]
    {
        fs::rename(from, to).map_err(|e| format!("重命名失败: {}", e))
    }
}

/// Windows：ERROR_ACCESS_DENIED(5) / ERROR_SHARING_VIOLATION(32) / ERROR_LOCK_VIOLATION(33)。
#[cfg(windows)]
fn is_transient_windows_rename_error(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(5) | Some(32) | Some(33))
        || matches!(
            err.kind(),
            std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::TimedOut
        )
}

/// 自定义主题目录：始终落在 `app_data_dir()/themes`，禁止写进 `.app` 或安装目录。
fn get_themes_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("获取数据目录失败: {}", e))?;
    let target = data_dir.join("themes");
    migrate_legacy_themes(&target, legacy_themes_dir().as_deref())?;
    Ok(target)
}

/// 旧版把主题写在可执行文件旁的 `themes/`（安装目录 / `.app/Contents/MacOS`）。
fn legacy_themes_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let install_dir = exe.parent()?;
    let themes = install_dir.join("themes");
    themes.is_dir().then_some(themes)
}

/// 原子不覆盖创建文件：仅在目标不存在时写入，并发存在同名文件时静默跳过。
fn write_if_absent(dest: &Path, content: &[u8]) -> Result<(), String> {
    let mut file = match OpenOptions::new().write(true).create_new(true).open(dest) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Ok(()),
        Err(e) => return Err(format!("创建迁移文件失败: {}", e)),
    };
    if let Err(e) = file.write_all(content).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(dest);
        return Err(format!("写入迁移文件失败: {}", e));
    }
    Ok(())
}

/// 一次性、非破坏性迁移：把遗留 `*.css` 拷到 app data，并用 `.migrated-v1` 防止已删主题复活。
pub(crate) fn migrate_legacy_themes(
    target_dir: &Path,
    legacy_dir: Option<&Path>,
) -> Result<(), String> {
    let _guard = MIGRATE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    if let Ok(meta) = fs::symlink_metadata(target_dir) {
        if meta.file_type().is_symlink() {
            return Err("主题目录不能是符号链接".to_string());
        }
    }
    if !target_dir.exists() {
        fs::create_dir_all(target_dir).map_err(|e| format!("创建主题目录失败: {}", e))?;
    }

    let marker = target_dir.join(".migrated-v1");
    if marker.exists() {
        return Ok(());
    }

    if let Some(legacy) = legacy_dir {
        if legacy.exists() && legacy != target_dir {
            if let Ok(entries) = fs::read_dir(legacy) {
                for entry in entries.flatten() {
                    let entry_path = entry.path();
                    // 跳过符号链接与非法/隐藏文件名（如 `.foo.css`）
                    if fs::symlink_metadata(&entry_path)
                        .map(|m| m.file_type().is_symlink() || !m.is_file())
                        .unwrap_or(true)
                    {
                        continue;
                    }
                    let name = entry.file_name();
                    let name_str = name.to_string_lossy();
                    let Ok(dest) = resolve_theme_path(target_dir, &name_str) else {
                        continue;
                    };
                    match fs::read(&entry_path) {
                        Ok(bytes) => {
                            if let Err(e) = write_if_absent(&dest, &bytes) {
                                eprintln!("迁移主题 {} 失败: {}", name_str, e);
                            }
                        }
                        Err(e) => {
                            eprintln!("读取遗留主题 {} 失败: {}", name_str, e);
                        }
                    }
                }
            }
        }
    }

    write_if_absent(&marker, b"1")?;
    Ok(())
}

/// 统一校验主题文件名：拒绝路径穿越、隐藏点文件、非 `.css` 名，以及符号链接目录/条目。
pub(crate) fn resolve_theme_path(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let invalid = || "无效的主题文件名".to_string();
    if name.is_empty() || name.starts_with('.') {
        return Err(invalid());
    }
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err(invalid());
    }
    if !name.ends_with(".css") || name.len() < 5 {
        return Err(invalid());
    }
    let as_path = Path::new(name);
    if as_path.components().count() != 1 {
        return Err(invalid());
    }
    if let Ok(meta) = fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() {
            return Err("主题目录不能是符号链接".to_string());
        }
    }
    let candidate = dir.join(name);
    if let Ok(meta) = fs::symlink_metadata(&candidate) {
        if meta.file_type().is_symlink() {
            return Err("主题文件不能是符号链接".to_string());
        }
    }
    Ok(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mdpp-{}-{}-{}",
            prefix,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn leftover_tmp(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                (name.starts_with(".mdpp.") && name.ends_with(".tmp")).then_some(name)
            })
            .collect()
    }

    #[test]
    fn startup_files_are_stashed_until_frontend_fetches() {
        let state = StartupFiles::new(vec!["/startup.md".to_string()]);

        // 前端就绪前（冷启动途中）到达的文件只暂存，不要求调用方 emit
        assert!(!state.stash(&["/forwarded.md".to_string()]));

        // 前端挂载后一次取走全部：冷启动参数 + 挂载前的二次启动转发
        assert_eq!(
            state.take(),
            vec!["/startup.md".to_string(), "/forwarded.md".to_string()]
        );
    }

    #[test]
    fn startup_files_stop_stashing_once_frontend_is_ready() {
        let state = StartupFiles::new(Vec::new());

        // 前端挂载拉取（此处为空）后即视为就绪
        assert!(state.take().is_empty());

        // 就绪后不再暂存，由调用方直接 emit；也不会再被后续拉取重复消费
        assert!(state.stash(&["/later.md".to_string()]));
        assert!(state.take().is_empty());
    }

    #[test]
    fn atomic_write_overwrites_without_leftover_temp() {
        let dir = test_dir("atomic-ok");
        let target = dir.join("note.md");
        fs::write(&target, b"old").unwrap();
        atomic_write(&target, b"new").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert!(leftover_tmp(&dir).is_empty(), "{:?}", leftover_tmp(&dir));
    }

    #[test]
    fn atomic_write_error_leaves_original_and_cleans_temp() {
        let dir = test_dir("atomic-err");
        let original = dir.join("note.md");
        fs::write(&original, b"original").unwrap();

        // 把目录当成写入目标，rename 文件→目录会失败
        let bad = dir.join("subdir");
        fs::create_dir(&bad).unwrap();
        assert!(atomic_write(&bad, b"new").is_err());

        assert_eq!(fs::read(&original).unwrap(), b"original");
        assert!(leftover_tmp(&dir).is_empty(), "{:?}", leftover_tmp(&dir));
        assert!(bad.is_dir());
    }

    #[test]
    fn migrate_legacy_themes_copies_css_once_and_does_not_resurrect() {
        let root = test_dir("themes-mig");
        let target = root.join("app-data").join("themes");
        let legacy = root.join("install").join("themes");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("legacy.css"), b"body{}").unwrap();
        fs::write(legacy.join("readme.txt"), b"no").unwrap();

        migrate_legacy_themes(&target, Some(&legacy)).unwrap();
        assert_eq!(fs::read(target.join("legacy.css")).unwrap(), b"body{}");
        assert!(target.join(".migrated-v1").exists());
        assert!(!target.join("readme.txt").exists());
        assert!(legacy.join("legacy.css").exists());

        fs::remove_file(target.join("legacy.css")).unwrap();
        migrate_legacy_themes(&target, Some(&legacy)).unwrap();
        assert!(!target.join("legacy.css").exists());
    }

    #[test]
    fn migrate_does_not_overwrite_existing_target_css() {
        let root = test_dir("themes-keep");
        let target = root.join("themes");
        let legacy = root.join("legacy");
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(&legacy).unwrap();
        fs::write(target.join("same.css"), b"new").unwrap();
        fs::write(legacy.join("same.css"), b"old").unwrap();
        migrate_legacy_themes(&target, Some(&legacy)).unwrap();
        assert_eq!(fs::read(target.join("same.css")).unwrap(), b"new");
    }

    #[test]
    fn resolve_theme_path_rejects_invalid_names() {
        let dir = Path::new("/tmp/themes");
        assert!(resolve_theme_path(dir, "../a.css").is_err());
        assert!(resolve_theme_path(dir, ".hidden.css").is_err());
        assert!(resolve_theme_path(dir, "a.txt").is_err());
        assert!(resolve_theme_path(dir, "").is_err());
        let ok = resolve_theme_path(dir, "ok.css").unwrap();
        assert_eq!(ok, dir.join("ok.css"));
    }

    #[test]
    fn atomic_write_supports_long_valid_filename() {
        let dir = test_dir("atomic-long");
        let long_name = format!("{}.md", "a".repeat(240));
        let target = dir.join(&long_name);
        atomic_write(&target, b"long ok").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"long ok");
        assert!(leftover_tmp(&dir).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_preserves_0600_mode_on_unix() {
        use std::os::unix::fs::PermissionsExt;
        let dir = test_dir("atomic-mode");
        let target = dir.join("secret.md");
        fs::write(&target, b"v1").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();

        atomic_write(&target, b"v2").unwrap();
        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(fs::read(&target).unwrap(), b"v2");
    }

    #[cfg(unix)]
    #[test]
    fn resolve_theme_path_rejects_symlink_entries_and_legacy_dotfiles() {
        use std::os::unix::fs::symlink;
        let root = test_dir("themes-sym");
        let themes = root.join("themes");
        let legacy = root.join("legacy");
        fs::create_dir_all(&themes).unwrap();
        fs::create_dir_all(&legacy).unwrap();

        let outside = root.join("outside.css");
        fs::write(&outside, b"secret").unwrap();
        symlink(&outside, themes.join("escape.css")).unwrap();
        assert!(resolve_theme_path(&themes, "escape.css").is_err());

        fs::write(legacy.join(".hidden.css"), b"dot").unwrap();
        fs::write(legacy.join("good.css"), b"good").unwrap();
        migrate_legacy_themes(&themes, Some(&legacy)).unwrap();
        assert!(!themes.join(".hidden.css").exists());
        assert_eq!(fs::read(themes.join("good.css")).unwrap(), b"good");
    }
}
