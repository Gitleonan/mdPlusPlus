use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::Manager;

/// 批注文件名只接受调用方传入的十六进制键（前端对归一化路径取 SHA-256 前 16 位），
/// 避免任何路径穿越。
fn is_valid_path_key(key: &str) -> bool {
    let raw = key.strip_prefix("fnv-").unwrap_or(key);
    !raw.is_empty() && raw.len() <= 64 && raw.bytes().all(|b| b.is_ascii_hexdigit())
}

fn annotations_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录: {e}"))?
        .join("annotations");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建批注目录失败: {e}"))?;
    Ok(dir)
}

fn annotation_file_path(app: &tauri::AppHandle, path_key: &str) -> Result<PathBuf, String> {
    if !is_valid_path_key(path_key) {
        return Err("非法的批注文件键".into());
    }
    Ok(annotations_dir(app)?.join(format!("{path_key}.json")))
}

/// 原子写：先写同目录临时文件再 rename，避免崩溃留下半截 JSON。
fn atomic_write(path: &Path, content: &str) -> std::io::Result<()> {
    let tmp = path.with_extension("json.tmp");
    {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

/// 读取批注文件；不存在返回 None（首次打开无批注，不是错误）。
#[tauri::command]
pub fn read_annotations(app: tauri::AppHandle, path_key: String) -> Result<Option<String>, String> {
    let path = annotation_file_path(&app, &path_key)?;
    match std::fs::read_to_string(&path) {
        Ok(content) => Ok(Some(content)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("读取批注失败: {err}")),
    }
}

/// 写入批注文件（读-改-写整体由前端串行化，保证最后一次写入完整覆盖）。
#[tauri::command]
pub fn write_annotations(app: tauri::AppHandle, path_key: String, content: String) -> Result<(), String> {
    let path = annotation_file_path(&app, &path_key)?;
    atomic_write(&path, &content).map_err(|e| format!("写入批注失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_key_accepts_sha_and_fnv() {
        assert!(is_valid_path_key("0123456789abcdef"));
        assert!(is_valid_path_key("fnv-1a2b3c4d"));
        assert!(is_valid_path_key("ABCDEF0123"));
    }

    #[test]
    fn path_key_rejects_traversal_and_garbage() {
        assert!(!is_valid_path_key(""));
        assert!(!is_valid_path_key("../secret"));
        assert!(!is_valid_path_key("a/b"));
        assert!(!is_valid_path_key("zz"));
        assert!(!is_valid_path_key(&"a".repeat(65)));
    }

    #[test]
    fn atomic_write_replaces_content() {
        let dir = std::env::temp_dir().join(format!("mdpp-ann-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("key.json");

        atomic_write(&path, "{\"version\":1}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"version\":1}");

        atomic_write(&path, "{\"version\":2}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"version\":2}");
        assert!(!path.with_extension("json.tmp").exists());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"version\":2}");

        std::fs::remove_dir_all(&dir).ok();
    }
}
