#[cfg(target_os = "windows")]
use std::ffi::OsString;
#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

/// 禁止子进程弹出控制台黑窗（仅 Windows 生效）
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// 禁止打开的可执行/脚本扩展名（与前端 `isDangerousLocalFile` 保持一致，经 canonicalize 后二次校验）。
const DANGEROUS_LOCAL_EXTS: &[&str] = &[
    "exe", "bat", "cmd", "com", "msi", "msp", "ps1", "vbs", "vbe", "js", "jse", "wsf", "wsh",
    "scr", "pif", "reg", "hta", "lnk", "cpl", "msc", "jar", "app", "command", "sh", "bash", "zsh",
    "csh", "pkg", "dmg", "workflow", "scpt", "applescript", "run", "bin", "out",
];

fn is_dangerous_local_path(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let trimmed = name.trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    let Some(dot) = trimmed.rfind('.') else {
        return false;
    };
    if dot == 0 {
        return false;
    }
    let ext = trimmed[dot + 1..].to_ascii_lowercase();
    DANGEROUS_LOCAL_EXTS.contains(&ext.as_str())
}

/// 校验并打开 Markdown 内点击的本地非 `.md` 文件：
/// 先 canonicalize 解析符号链接，再对真实目标执行危险扩展名拦截（防止 `doc.pdf -> evil.sh` 绕过）。
#[tauri::command]
pub async fn open_local_file(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let raw_path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = validate_safe_local_file(&raw_path)?;
        open_file(&canonical)
    })
    .await
    .map_err(|e| format!("打开文件失败: {}", e))?
}

fn validate_safe_local_file(path: &Path) -> Result<PathBuf, String> {
    if is_dangerous_local_path(path) {
        return Err("出于安全考虑，已阻止打开该本地文件".to_string());
    }
    let canonical = std::fs::canonicalize(path)
        .map_err(|e| format!("文件不存在或无法访问: {}", e))?;
    if !canonical.is_file() {
        return Err("目标路径不是普通文件".to_string());
    }
    if is_dangerous_local_path(&canonical) {
        return Err("出于安全考虑，已阻止打开该本地文件".to_string());
    }
    Ok(canonical)
}

/// 用系统默认程序打开任意文件（绕过 opener plugin 的路径 ACL）
/// 适用于打开 app data dir 下的临时导出文件等不受 opener plugin 信任的路径
#[tauri::command]
pub async fn open_file_with_system(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || open_file(&path))
        .await
        .map_err(|e| format!("打开文件失败: {}", e))?
}

/// Windows：在工作线程上初始化 STA COM 后直接调用 `ShellExecuteW`，避免 `cmd /C start` 解析 `&` `|` `^` `%`。
#[cfg(target_os = "windows")]
fn open_file(path: &Path) -> Result<(), String> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    struct ComStaGuard(bool);
    impl Drop for ComStaGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    if !path.exists() {
        return Err(format!("文件不存在: {}", path.display()));
    }

    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    let _com_guard = ComStaGuard(hr.is_ok());

    let wide_path: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide_path.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (result.0 as isize) <= 32 {
        return Err(format!(
            "启动关联程序失败: ShellExecuteW 返回 {}",
            result.0 as isize
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn open_file(path: &Path) -> Result<(), String> {
    Command::new("open")
        .arg(path)
        .spawn()
        .map_err(|e| format!("启动关联程序失败: {}", e))?;
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_file(path: &Path) -> Result<(), String> {
    Command::new("xdg-open")
        .arg(path)
        .spawn()
        .map_err(|e| format!("启动关联程序失败: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn open_containing_folder(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("文件路径不能为空".to_string());
    }

    let path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || reveal_path(&path))
        .await
        .map_err(|e| format!("打开所在位置失败: {}", e))?
}

/// 检查 md++ 是否为 .md 文件的默认打开程序
///
/// 与「双击实际行为」对齐：解析 UserChoice → ProgID → shell\open\command → exe 路径，
/// 并与当前 exe 比对，避免「残留字符串在但 ProgID 已删」这类误报。
#[tauri::command]
pub async fn check_file_association() -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(check_file_association_windows)
            .await
            .map_err(|e| format!("检测默认程序失败: {}", e))?
    }

    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(check_file_association_macos)
            .await
            .map_err(|e| format!("检测默认程序失败: {}", e))?
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Ok(false)
    }
}

/// 将 md++ 注册为 .md / .markdown 文件的默认打开方式
///
/// 两步走：
/// 1. 用 `reg add` 写入 ProgID 定义 (MdppMarkdown)、OpenWithProgids、右键菜单、
///    RegisteredApplications/Capabilities —— 让 md++ 出现在「打开方式」与系统默认应用列表。
/// 2. 用系统 COM API `IApplicationAssociationRegistration::SetAppAsDefault` 写入
///    带 Hash 校验的 UserChoice 键 —— 这一步决定双击时实际打开哪个程序，
///    无法用 `reg add` 伪造（Hash 算法非公开且会变动）。
#[tauri::command]
pub async fn register_file_association() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(register_file_association_windows)
            .await
            .map_err(|e| format!("注册默认程序失败: {}", e))?
    }

    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(register_file_association_macos)
            .await
            .map_err(|e| format!("注册默认程序失败: {}", e))?
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Err("文件关联注册仅在 Windows / macOS 上支持".to_string())
    }
}

/// macOS Launch Services / CoreFoundation FFI。拥有的 `CFTypeRef` 一律包进 `CfRef`，
/// `Drop` 时 `CFRelease`，避免泄漏。不调用 `swift`、不写 `/tmp` 临时脚本。
#[cfg(target_os = "macos")]
mod macos_launch_services {
    use std::ffi::{c_char, c_void, CStr};
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::ptr;

    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFURLRef = *const c_void;
    type CFBundleRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFIndex = isize;
    type Boolean = u8;
    type OSStatus = i32;
    type LSRolesMask = u32;
    type CFStringEncoding = u32;

    const K_CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;
    const K_LS_ROLES_ALL: LSRolesMask = 0xFFFF_FFFF;
    const DEV_BUNDLE_ID: &str = "com.easymd.app";
    const MARKDOWN_UTI: &str = "net.daringfireball.markdown";
    const TAG_CLASS_FILENAME_EXTENSION: &str = "public.filename-extension";

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            numBytes: CFIndex,
            encoding: CFStringEncoding,
            isExternalRepresentation: Boolean,
        ) -> CFStringRef;
        fn CFStringGetLength(theString: CFStringRef) -> CFIndex;
        fn CFStringGetMaximumSizeForEncoding(
            length: CFIndex,
            encoding: CFStringEncoding,
        ) -> CFIndex;
        fn CFStringGetCString(
            theString: CFStringRef,
            buffer: *mut c_char,
            bufferSize: CFIndex,
            encoding: CFStringEncoding,
        ) -> Boolean;
        fn CFURLCreateFromFileSystemRepresentation(
            allocator: CFAllocatorRef,
            buffer: *const u8,
            bufLen: CFIndex,
            isDirectory: Boolean,
        ) -> CFURLRef;
        fn CFBundleCreate(allocator: CFAllocatorRef, bundleURL: CFURLRef) -> CFBundleRef;
        fn CFBundleGetIdentifier(bundle: CFBundleRef) -> CFStringRef;
        fn CFRelease(cf: CFTypeRef);
    }

    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn LSRegisterURL(inURL: CFURLRef, inUpdate: Boolean) -> OSStatus;
        fn LSCopyDefaultRoleHandlerForContentType(
            inContentType: CFStringRef,
            inRole: LSRolesMask,
        ) -> CFStringRef;
        fn LSSetDefaultRoleHandlerForContentType(
            inContentType: CFStringRef,
            inRole: LSRolesMask,
            inHandlerBundleID: CFStringRef,
        ) -> OSStatus;
        fn UTTypeCreatePreferredIdentifierForTag(
            inTagClass: CFStringRef,
            inTag: CFStringRef,
            inConformingToUTI: CFStringRef,
        ) -> CFStringRef;
    }

    /// 拥有一个 `CFTypeRef`；离开作用域时 `CFRelease`。
    struct CfRef(CFTypeRef);

    impl CfRef {
        fn new(ptr: CFTypeRef) -> Option<Self> {
            if ptr.is_null() {
                None
            } else {
                Some(Self(ptr))
            }
        }

        fn as_ptr(&self) -> CFTypeRef {
            self.0
        }
    }

    impl Drop for CfRef {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) }
            }
        }
    }

    fn cfstring_from_str_inner(s: &str) -> Option<CfRef> {
        unsafe {
            CfRef::new(CFStringCreateWithBytes(
                ptr::null(),
                s.as_ptr(),
                s.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
                0,
            ))
        }
    }

    #[cfg(test)]
    pub(super) fn cfstring_to_string_from_utf8(s: &str) -> Option<String> {
        let owned = cfstring_from_str_inner(s)?;
        cfstring_to_string(owned.as_ptr())
    }

    fn cfstring_to_string(s: CFStringRef) -> Option<String> {
        if s.is_null() {
            return None;
        }
        unsafe {
            let len = CFStringGetLength(s);
            let max = CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8);
            if max < 0 {
                return None;
            }
            let mut buf = vec![0u8; (max as usize) + 1];
            let ok = CFStringGetCString(
                s,
                buf.as_mut_ptr() as *mut c_char,
                buf.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
            );
            if ok == 0 {
                return None;
            }
            let cstr = CStr::from_ptr(buf.as_ptr() as *const c_char);
            Some(cstr.to_string_lossy().into_owned())
        }
    }

    fn cfurl_from_path(path: &Path, is_directory: bool) -> Result<CfRef, String> {
        let raw = path.as_os_str().as_bytes();
        unsafe {
            CfRef::new(CFURLCreateFromFileSystemRepresentation(
                ptr::null(),
                raw.as_ptr(),
                raw.len() as CFIndex,
                if is_directory { 1 } else { 0 },
            ))
            .ok_or_else(|| format!("无法创建 CFURL: {}", path.display()))
        }
    }

    /// 从当前可执行文件向上查找最近的 `*.app` 包。
    pub(super) fn enclosing_app_bundle() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        let mut current = exe.as_path();
        while let Some(parent) = current.parent() {
            if parent.extension().and_then(|e| e.to_str()) == Some("app") {
                return Some(parent.to_path_buf());
            }
            current = parent;
        }
        None
    }

    fn read_bundle_identifier(bundle_path: &Path) -> Result<String, String> {
        let url = cfurl_from_path(bundle_path, true)?;
        unsafe {
            let bundle = CfRef::new(CFBundleCreate(ptr::null(), url.as_ptr()))
                .ok_or_else(|| "无法读取 app bundle".to_string())?;
            let id_ref = CFBundleGetIdentifier(bundle.as_ptr());
            if id_ref.is_null() {
                return Err("bundle 缺少 CFBundleIdentifier".to_string());
            }
            cfstring_to_string(id_ref).ok_or_else(|| "无法读取 CFBundleIdentifier".to_string())
        }
    }

    /// 开发态没有 `.app` 时回退到 `tauri.conf.json` 的 identifier。
    fn expected_bundle_id() -> String {
        enclosing_app_bundle()
            .and_then(|p| read_bundle_identifier(&p).ok())
            .unwrap_or_else(|| DEV_BUNDLE_ID.to_string())
    }

    fn preferred_uti_for_ext(ext: &str) -> Option<String> {
        let tag_class = cfstring_from_str_inner(TAG_CLASS_FILENAME_EXTENSION)?;
        let tag = cfstring_from_str_inner(ext)?;
        unsafe {
            let uti = UTTypeCreatePreferredIdentifierForTag(
                tag_class.as_ptr(),
                tag.as_ptr(),
                ptr::null(),
            );
            let owned = CfRef::new(uti)?;
            cfstring_to_string(owned.as_ptr())
        }
    }

    /// `.md` / `.markdown` 的动态 UTI，并去重附上 `net.daringfireball.markdown`。
    pub(super) fn resolve_markdown_utis() -> Vec<String> {
        let mut utis = Vec::new();
        let mut push = |value: String| {
            if !utis.iter().any(|u: &String| u.eq_ignore_ascii_case(&value)) {
                utis.push(value);
            }
        };
        for ext in ["md", "markdown"] {
            if let Some(uti) = preferred_uti_for_ext(ext) {
                push(uti);
            }
        }
        push(MARKDOWN_UTI.to_string());
        utis
    }

    fn copy_default_handler(uti: &str) -> Result<Option<String>, String> {
        let uti_cf =
            cfstring_from_str_inner(uti).ok_or_else(|| format!("无法创建 UTI CFString: {uti}"))?;
        unsafe {
            let handler = LSCopyDefaultRoleHandlerForContentType(uti_cf.as_ptr(), K_LS_ROLES_ALL);
            if handler.is_null() {
                return Ok(None);
            }
            let owned = CfRef::new(handler);
            Ok(owned.and_then(|h| cfstring_to_string(h.as_ptr())))
        }
    }

    pub(super) fn check_file_association_macos() -> Result<bool, String> {
        let expected = expected_bundle_id();
        let uti = preferred_uti_for_ext("md").unwrap_or_else(|| MARKDOWN_UTI.to_string());
        match copy_default_handler(&uti)? {
            Some(handler) => Ok(handler.eq_ignore_ascii_case(&expected)),
            None => Ok(false),
        }
    }

    pub(super) fn register_file_association_macos() -> Result<(), String> {
        let bundle_path = enclosing_app_bundle().ok_or_else(|| {
            "当前不是 .app 包内运行，无法注册文件关联。请使用安装后的 md++.app".to_string()
        })?;
        let bundle_id = read_bundle_identifier(&bundle_path)?;
        let bundle_url = cfurl_from_path(&bundle_path, true)?;
        unsafe {
            let status = LSRegisterURL(bundle_url.as_ptr(), 1);
            if status != 0 {
                return Err(format!("LSRegisterURL 失败: {status}"));
            }
        }
        let id_cf = cfstring_from_str_inner(&bundle_id)
            .ok_or_else(|| "无法创建 bundle id CFString".to_string())?;
        for uti in resolve_markdown_utis() {
            let uti_cf = cfstring_from_str_inner(&uti)
                .ok_or_else(|| format!("无法创建 UTI CFString: {uti}"))?;
            unsafe {
                let status = LSSetDefaultRoleHandlerForContentType(
                    uti_cf.as_ptr(),
                    K_LS_ROLES_ALL,
                    id_cf.as_ptr(),
                );
                if status != 0 {
                    return Err(format!("设置默认处理程序失败 ({uti}): {status}"));
                }
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn register_file_association_macos() -> Result<(), String> {
    macos_launch_services::register_file_association_macos()
}

#[cfg(target_os = "macos")]
fn check_file_association_macos() -> Result<bool, String> {
    macos_launch_services::check_file_association_macos()
}

/// 读取 HKCU 注册表某键的默认值（REG_SZ）。键不存在或无值时返回 None。
#[cfg(target_os = "windows")]
fn reg_query_default(key: &str) -> Option<String> {
    let output = Command::new("reg")
        .args(["query", key, "/ve"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    // 输出形如：
    //   HKEY_CURRENT_USER\...\key
    //       (默认)    REG_SZ    MdppMarkdown
    // 中文系统下默认值名是 "(默认)"，英文是 "(Default)"，按 REG_SZ 行提取最稳。
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        let line = line.trim();
        if line.contains("REG_SZ") {
            if let Some(idx) = line.find("REG_SZ") {
                let val = line[idx + "REG_SZ".len()..].trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

/// 从 `"<exe>" "%1"` 形式的 command 字符串中提取 exe 路径。
/// 处理带引号/不带引号两种写法，忽略 `%1` 等参数。
#[cfg(target_os = "windows")]
fn extract_exe_from_command(cmd: &str) -> Option<PathBuf> {
    let cmd = cmd.trim();
    let exe = if let Some(rest) = cmd.strip_prefix('"') {
        rest.split('"').next()?
    } else {
        cmd.split_whitespace().next()?
    };
    Some(PathBuf::from(exe))
}

/// 规范化两个 exe 路径后比较是否指向同一文件（大小写不敏感、忽略 \\?\ 前缀）。
#[cfg(target_os = "windows")]
fn exe_paths_match(a: &Path, b: &Path) -> bool {
    let canon = |p: &Path| {
        p.to_string_lossy()
            .trim_start_matches(r"\\?\")
            .trim_start_matches(r"\??\")
            .to_lowercase()
    };
    canon(a) == canon(b)
}

/// Windows 检测：完整解析 UserChoice → ProgID → shell\open\command → exe 路径，
/// 与当前 exe 比对。任一环缺失即返回 false。
#[cfg(target_os = "windows")]
fn check_file_association_windows() -> Result<bool, String> {
    let current_exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {}", e))?;

    for ext in [".md", ".markdown"] {
        // 1. 优先读 UserChoice.ProgId（决定双击行为的键）
        let user_choice_key = format!(
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{}\UserChoice",
            ext
        );
        let mut progid = reg_query_default(&user_choice_key);
        // 默认值名是 ProgId，上面读的是 (默认)，可能为空 —— 再按值名 ProgId 读一次
        if progid.is_none() {
            progid = reg_query_named(&user_choice_key, "ProgId");
        }

        // 2. 回退读旧式关联 HKCU\Software\Classes\.ext 默认值
        if progid.is_none() {
            progid = reg_query_default(&format!(r"HKCU\Software\Classes\{}", ext));
        }

        let progid = match progid {
            Some(p) if !p.is_empty() => p,
            _ => return Ok(false),
        };

        // 3. 解析 ProgID 的 shell\open\command 默认值，提取 exe 路径
        let command_key = format!(r"HKCU\Software\Classes\{}\shell\open\command", progid);
        let command = match reg_query_default(&command_key) {
            Some(c) if !c.is_empty() => c,
            _ => return Ok(false),
        };
        let assoc_exe = match extract_exe_from_command(&command) {
            Some(p) => p,
            None => return Ok(false),
        };

        // 4. 与当前 exe 比对
        if !exe_paths_match(&assoc_exe, &current_exe) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// 读取注册表某键下指定值名（REG_SZ）。键不存在或无值时返回 None。
#[cfg(target_os = "windows")]
fn reg_query_named(key: &str, value_name: &str) -> Option<String> {
    let output = Command::new("reg")
        .args(["query", key, "/v", value_name])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        let line = line.trim();
        if line.contains("REG_SZ") {
            if let Some(idx) = line.find("REG_SZ") {
                let val = line[idx + "REG_SZ".len()..].trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

/// 写入一条注册表字符串值（HKCU）。失败返回中文错误。
#[cfg(target_os = "windows")]
fn reg_add_str(key: &str, value_name: Option<&str>, data: &str) -> Result<(), String> {
    let mut cmd = Command::new("reg");
    cmd.arg("add").arg(key);
    match value_name {
        Some(name) => {
            cmd.arg("/v").arg(name);
        }
        None => {
            cmd.arg("/ve");
        }
    }
    cmd.arg("/d").arg(data).arg("/f");
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd
        .output()
        .map_err(|e| format!("执行注册表命令失败: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("注册表写入失败: {}", stderr));
    }
    Ok(())
}

/// Windows 注册：写入 ProgID 定义链并清除残留 UserChoice，使双击回退到我们的 ProgID。
///
/// 不使用 `IApplicationAssociationRegistration::SetAppAsDefault`：该 API 在
/// Win10 1803+ 因 UserChoice Hash 校验加强而返回 E_FAIL (0x80004005)，且 Hash 算法
/// 非公开无法伪造。可靠做法是删除 UserChoice 键，让 Explorer 回退到
/// `HKCR\.ext → ProgID` 映射（由步骤 1 写入）。
#[cfg(target_os = "windows")]
fn register_file_association_windows() -> Result<(), String> {
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    let exe_path = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {}", e))?;
    let exe_str = exe_path.to_string_lossy().to_string();
    let open_cmd = format!("\"{}\" \"%1\"", exe_str);
    let icon_cmd = format!("\"{}\",0", exe_str);

    // --- 步骤 1：写入 ProgID 定义、扩展名默认值、OpenWithProgids、右键菜单、Capabilities ---
    // ProgID：MdppMarkdown
    reg_add_str(r"HKCU\Software\Classes\MdppMarkdown", None, "Markdown 文件")?;
    reg_add_str(
        r"HKCU\Software\Classes\MdppMarkdown",
        Some("FriendlyTypeName"),
        "Markdown 文件",
    )?;
    reg_add_str(
        r"HKCU\Software\Classes\MdppMarkdown\DefaultIcon",
        None,
        &icon_cmd,
    )?;
    reg_add_str(r"HKCU\Software\Classes\MdppMarkdown\shell", None, "open")?;
    reg_add_str(
        r"HKCU\Software\Classes\MdppMarkdown\shell\open\command",
        None,
        &open_cmd,
    )?;

    // 扩展名默认值 + OpenWithProgids + 右键菜单（.md / .markdown）
    for ext in [".md", ".markdown"] {
        let ext_key = format!(r"HKCU\Software\Classes\{}", ext);
        reg_add_str(&ext_key, None, "MdppMarkdown")?;
        reg_add_str(
            &format!(r"{}\OpenWithProgids", ext_key),
            Some("MdppMarkdown"),
            "",
        )?;
        reg_add_str(
            &format!(r"{}\shell\OpenWithMdpp", ext_key),
            None,
            "用 md++ 打开",
        )?;
        reg_add_str(
            &format!(r"{}\shell\OpenWithMdpp\command", ext_key),
            None,
            &open_cmd,
        )?;
    }

    // Capabilities：让 md++ 出现在系统「默认应用」列表
    reg_add_str(
        r"HKCU\Software\md++\Capabilities",
        Some("ApplicationName"),
        "md++",
    )?;
    reg_add_str(
        r"HKCU\Software\md++\Capabilities",
        Some("ApplicationDescription"),
        "Windows 轻量便捷的 Markdown 阅读器",
    )?;
    reg_add_str(
        r"HKCU\Software\md++\Capabilities\FileAssociations",
        Some(".md"),
        "MdppMarkdown",
    )?;
    reg_add_str(
        r"HKCU\Software\md++\Capabilities\FileAssociations",
        Some(".markdown"),
        "MdppMarkdown",
    )?;
    reg_add_str(
        r"HKCU\Software\RegisteredApplications",
        Some("md++"),
        "Software\\md++\\Capabilities",
    )?;

    // --- 步骤 2：删除残留 UserChoice，使 Explorer 回退到上面的 .ext → ProgID 映射 ---
    // UserChoice 带 Hash 校验，无法用 reg add 伪造；直接删除整个键，双击即回退到
    // HKCR\.ext 默认值指向的 ProgID（MdppMarkdown），这是我们写入的可信链。
    for ext in [".md", ".markdown"] {
        let user_choice_key = format!(
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{}\UserChoice",
            ext
        );
        // /f 忽略「键不存在」错误；忽略执行失败（键可能本就不存在）
        let _ = Command::new("reg")
            .args(["delete", &user_choice_key, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }

    // --- 步骤 3：刷新 Shell 关联与图标缓存 ---
    // SHCNE_ASSOCCHANGED 通知资源管理器重读关联；若不刷新，旧图标/旧默认可能继续缓存。
    unsafe {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn reveal_path(path: &Path) -> Result<(), String> {
    let mut select_arg = OsString::from("/select,");
    select_arg.push(path.as_os_str());
    Command::new("explorer.exe")
        .arg(select_arg)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动资源管理器失败: {}", e))?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn reveal_path(path: &Path) -> Result<(), String> {
    Command::new("open")
        .arg("-R")
        .arg(path)
        .spawn()
        .map_err(|e| format!("启动 Finder 失败: {}", e))?;
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn reveal_path(path: &Path) -> Result<(), String> {
    let target = path.parent().unwrap_or(path);
    Command::new("xdg-open")
        .arg(target)
        .spawn()
        .map_err(|e| format!("启动文件管理器失败: {}", e))?;
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::macos_launch_services::{
        cfstring_to_string_from_utf8, check_file_association_macos, resolve_markdown_utis,
    };

    #[test]
    fn cfstring_roundtrips_utf8_and_cjk() {
        for s in ["hello", "测试一下", "ce'shi'yi'xia", "文件.md"] {
            assert_eq!(cfstring_to_string_from_utf8(s).as_deref(), Some(s));
        }
    }

    #[test]
    fn resolve_markdown_utis_includes_daringfireball() {
        let utis = resolve_markdown_utis();
        assert!(
            utis.iter()
                .any(|u| u.eq_ignore_ascii_case("net.daringfireball.markdown")),
            "{utis:?}"
        );
    }

    #[test]
    fn check_file_association_macos_does_not_spawn_swift_or_touch_tmp() {
        let forbidden = [
            "/tmp/mdpp_check_default.md",
            "/tmp/mdpp_check_default.swift",
            "/tmp/mdpp_register_default.swift",
            "/tmp/mdpp_default.md",
            "/tmp/mdpp_default.markdown",
        ];
        let before: Vec<_> = forbidden
            .iter()
            .map(|p| std::fs::metadata(p).ok().and_then(|m| m.modified().ok()))
            .collect();

        let result = check_file_association_macos();
        assert!(result.is_ok(), "{result:?}");

        for (path, prev) in forbidden.iter().zip(before) {
            let after = std::fs::metadata(path).ok().and_then(|m| m.modified().ok());
            assert_eq!(after, prev, "must not create or rewrite {path}");
        }
    }
}

#[cfg(test)]
mod local_file_security_tests {
    use super::*;

    #[test]
    fn dangerous_extension_check_handles_trailing_dots_and_spaces() {
        assert!(is_dangerous_local_path(Path::new("/tmp/run.sh")));
        assert!(is_dangerous_local_path(Path::new("C:\\tmp\\a.EXE.")));
        assert!(is_dangerous_local_path(Path::new("C:\\tmp\\a.bat ")));
        assert!(!is_dangerous_local_path(Path::new("/tmp/spec.pdf")));
    }

    #[cfg(unix)]
    #[test]
    fn validate_safe_local_file_blocks_symlink_to_executable_and_allows_pdf() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!(
            "mdpp-opener-sec-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let script = dir.join("evil.sh");
        std::fs::write(&script, "#!/bin/sh\necho hi").unwrap();
        let disguised = dir.join("safe.pdf");
        symlink(&script, &disguised).unwrap();
        assert!(validate_safe_local_file(&disguised).is_err());

        let pdf = dir.join("real.pdf");
        std::fs::write(&pdf, b"%PDF-1.4").unwrap();
        assert!(validate_safe_local_file(&pdf).is_ok());
    }
}
