// ABOUTME: Reports whether Surf is installed and which extension id it registered.
// ABOUTME: The live connection probe runs only when setup asks for a test.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::dependencies::browsers::InstalledBrowser;
use crate::dependencies::exec::run_capture;

const SURF_SOURCE: &str = "npm:surf-cli";
/// Read-only tab list. surf-cli 2.21.0 tells you to restart the browser and run `surf tab.list`, which talks to the native host.
const SURF_PROBE_ARGS: &[&str] = &["tab.list"];
const HOST_MANIFEST: &str = "surf.browser.host.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SurfPackage {
    pub installed: bool,
    pub enabled: bool,
}

pub fn surf_package_state(agent_dir: &Path) -> SurfPackage {
    let packages = global_packages();
    interpret_surf(agent_dir, &packages)
}

pub fn interpret_surf(agent_dir: &Path, packages: &[Value]) -> SurfPackage {
    let installed = agent_dir
        .join("npm")
        .join("node_modules")
        .join("surf-cli")
        .join("package.json")
        .is_file();
    let enabled = packages
        .iter()
        .any(|entry| is_surf(entry) && is_enabled(entry));
    SurfPackage { installed, enabled }
}

pub fn surf_cli(agent_dir: &Path) -> Option<PathBuf> {
    let bin = agent_dir.join("npm").join("node_modules").join(".bin");
    let name = if cfg!(windows) { "surf.cmd" } else { "surf" };
    let path = bin.join(name);
    path.is_file().then_some(path)
}

pub fn valid_extension_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 32 && bytes.iter().all(|byte| (b'a'..=b'p').contains(byte))
}

pub fn allowed_connect_browser(browser: &str) -> bool {
    matches!(browser, "chrome" | "chromium" | "brave" | "edge")
}

/// The extension ID `surf install` last registered for the first of `browsers` that has one.
pub fn registered_extension_id<'a>(browsers: impl IntoIterator<Item = &'a str>) -> Option<String> {
    browsers
        .into_iter()
        .filter_map(manifest_path)
        .find_map(|path| extension_id_in(&std::fs::read_to_string(path).ok()?))
}

/// surf-cli's `scripts/install-native-host.cjs` writes one manifest for every browser on
/// Windows (the registry points each browser at it) and one per browser elsewhere.
fn manifest_path(browser: &str) -> Option<PathBuf> {
    if cfg!(windows) {
        return Some(dirs::data_local_dir()?.join("surf-cli").join(HOST_MANIFEST));
    }
    let profile = if cfg!(target_os = "macos") {
        match browser {
            "chrome" => "Library/Application Support/Google/Chrome",
            "chromium" => "Library/Application Support/Chromium",
            "brave" => "Library/Application Support/BraveSoftware/Brave-Browser",
            "edge" => "Library/Application Support/Microsoft Edge",
            _ => return None,
        }
    } else {
        match browser {
            "chrome" => ".config/google-chrome",
            "chromium" => ".config/chromium",
            "brave" => ".config/BraveSoftware/Brave-Browser",
            "edge" => ".config/microsoft-edge",
            _ => return None,
        }
    };
    Some(
        dirs::home_dir()?
            .join(profile)
            .join("NativeMessagingHosts")
            .join(HOST_MANIFEST),
    )
}

/// `surf install` appends each new origin, so the last valid one is the latest.
fn extension_id_in(manifest: &str) -> Option<String> {
    let root: Value = serde_json::from_str(manifest).ok()?;
    root.get("allowed_origins")?
        .as_array()?
        .iter()
        .rev()
        .filter_map(Value::as_str)
        .find_map(|origin| {
            let id = origin
                .strip_prefix("chrome-extension://")?
                .trim_end_matches('/');
            valid_extension_id(id).then(|| id.to_string())
        })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SurfStatus {
    pub installed: bool,
    pub enabled: bool,
    pub extension_id: Option<String>,
    pub snap: bool,
    pub test_ok: Option<bool>,
    pub test_detail: Option<String>,
}

pub fn status_report(
    package: SurfPackage,
    browser_snaps: impl IntoIterator<Item = bool>,
    extension_id: Option<String>,
    test: Option<Result<(), String>>,
) -> SurfStatus {
    let snap = browser_snaps.into_iter().any(|flag| flag);
    let (test_ok, test_detail) = match test {
        Some(Ok(())) => (Some(true), None),
        Some(Err(detail)) => (Some(false), Some(detail)),
        None => (None, None),
    };
    SurfStatus {
        installed: package.installed,
        enabled: package.enabled,
        extension_id,
        snap,
        test_ok,
        test_detail,
    }
}

/// The `surf_status` fields, without the host-response envelope.
pub fn surf_status_body(
    package: SurfPackage,
    browsers: &[InstalledBrowser],
    extension_id: Option<String>,
    test: Option<Result<(), String>>,
) -> Value {
    let report = status_report(
        package,
        browsers.iter().map(|browser| browser.snap),
        extension_id,
        test,
    );
    let mut body = json!({
        "installed": report.installed,
        "enabled": report.enabled,
        "extensionId": report.extension_id,
        "browsers": browsers,
        "snap": report.snap,
    });
    if let Some(ok) = report.test_ok {
        body["test"] = json!({ "ok": ok, "detail": report.test_detail });
        if let Some(reason) = (!ok)
            .then(|| report.test_detail.as_deref().and_then(failure_reason))
            .flatten()
        {
            body["test"]["reason"] = json!(reason);
        }
    }
    body
}

/// Surf's CLI reaches the browser through a pipe its native host opens. No pipe
/// means the browser is closed or the Surf extension is not running in it.
fn failure_reason(detail: &str) -> Option<&'static str> {
    let lower = detail.to_ascii_lowercase();
    if lower.contains("socket not found") || lower.contains("socket connect failed") {
        Some("browser_closed")
    } else if lower.contains("timed out") {
        Some("timeout")
    } else {
        None
    }
}

fn failure_line(text: &str) -> Option<&str> {
    let mut lines = text.lines().map(str::trim).filter(|line| !line.is_empty());
    lines
        .clone()
        .find(|line| line.starts_with("Error:"))
        .or_else(|| lines.next_back())
}

pub async fn probe_connection(cli: &Path) -> Result<(), String> {
    let args = SURF_PROBE_ARGS
        .iter()
        .map(|arg| (*arg).to_string())
        .collect::<Vec<_>>();
    let captured = run_capture(
        cli,
        &args,
        Some(&crate::pi::binary::build_augmented_path()),
        std::time::Duration::from_secs(8),
    )
    .await?;
    if captured.status_ok {
        return Ok(());
    }
    let text = if captured.stderr.trim().is_empty() {
        captured.stdout.trim()
    } else {
        captured.stderr.trim()
    };
    Err(failure_line(text)
        .unwrap_or("Surf did not connect")
        .to_string())
}

fn global_packages() -> Vec<Value> {
    let Ok(path) = crate::pi::launch::settings_path("global", "") else {
        return Vec::new();
    };
    let Ok(root) = crate::data::atomic_json::read_object(&path) else {
        return Vec::new();
    };
    root.get("packages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn is_surf(entry: &Value) -> bool {
    match entry {
        Value::String(source) => source == SURF_SOURCE,
        Value::Object(object) => object.get("source").and_then(Value::as_str) == Some(SURF_SOURCE),
        _ => false,
    }
}

fn is_enabled(entry: &Value) -> bool {
    match entry {
        Value::String(_) => true,
        Value::Object(object) => !matches!(
            object.get("extensions").and_then(Value::as_array),
            Some(items) if items.is_empty()
        ),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dependencies::browsers::InstalledBrowser;
    use serde_json::json;
    use std::fs;

    fn disabled() -> Value {
        json!({
            "source": "npm:surf-cli",
            "extensions": [],
            "skills": [],
            "prompts": [],
            "themes": []
        })
    }

    #[test]
    fn package_state_reads_the_three_settings_shapes() {
        let dir = std::env::temp_dir().join(format!("spopi-surf-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let package_json = dir
            .join("npm")
            .join("node_modules")
            .join("surf-cli")
            .join("package.json");
        fs::create_dir_all(package_json.parent().unwrap()).unwrap();
        fs::write(&package_json, "{}").unwrap();

        let absent = interpret_surf(&dir, &[]);
        assert!(absent.installed);
        assert!(!absent.enabled);

        let enabled = interpret_surf(&dir, &[json!("npm:surf-cli")]);
        assert!(enabled.enabled);

        let off = interpret_surf(&dir, &[disabled()]);
        assert!(!off.enabled);

        let missing = interpret_surf(Path::new("does-not-exist"), &[json!("npm:surf-cli")]);
        assert!(!missing.installed);
        assert!(missing.enabled);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extension_id_is_thirty_two_letters_a_to_p() {
        assert!(valid_extension_id("abcdefghijklmnopabcdefghijklmnop"));
        assert!(!valid_extension_id("abcdefghijklmnopabcdefghijklmno"));
        assert!(!valid_extension_id("abcdefghijklmnopabcdefghijklmnoq"));
        assert!(!allowed_connect_browser("firefox"));
        assert!(allowed_connect_browser("edge"));
    }

    #[test]
    fn registered_id_is_the_last_valid_allowed_origin() {
        let manifest = json!({
            "name": "surf.browser.host",
            "allowed_origins": [
                "chrome-extension://abcdefghijklmnopabcdefghijklmnop/",
                "chrome-extension://eephfmagafmglkahpommaflgnepcaijl/",
                "chrome-extension://not-an-id/"
            ]
        })
        .to_string();
        assert_eq!(
            extension_id_in(&manifest).as_deref(),
            Some("eephfmagafmglkahpommaflgnepcaijl")
        );
        assert_eq!(extension_id_in(r#"{"allowed_origins":[]}"#), None);
        assert_eq!(extension_id_in("not json"), None);
    }

    #[test]
    fn a_failed_probe_names_the_error_line_not_the_doctor_hint() {
        let stderr = "Error: Socket connect failed: Socket not found.\nAttempted socket: //./pipe/surf\nRun `surf doctor --browser all` for detailed native host diagnostics.\n";
        assert_eq!(
            failure_line(stderr),
            Some("Error: Socket connect failed: Socket not found.")
        );
        assert_eq!(failure_line("only line\n"), Some("only line"));
        assert_eq!(failure_line("  \n"), None);
        assert_eq!(failure_reason("surf.cmd timed out"), Some("timeout"));
    }

    #[test]
    fn surf_status_reports_browsers_snap_and_skips_the_live_test() {
        let browsers = vec![InstalledBrowser {
            id: "chrome".into(),
            name: "Google Chrome".into(),
            path: "chrome".into(),
            snap: true,
        }];
        let idle = surf_status_body(
            SurfPackage {
                installed: true,
                enabled: true,
            },
            &browsers,
            None,
            None,
        );
        assert_eq!(idle["installed"], true);
        assert_eq!(idle["snap"], true);
        assert_eq!(idle["extensionId"], Value::Null);
        assert!(idle.get("test").is_none());
        assert_eq!(idle["browsers"][0]["id"], "chrome");

        let tested = surf_status_body(
            SurfPackage {
                installed: true,
                enabled: false,
            },
            &browsers,
            Some("eephfmagafmglkahpommaflgnepcaijl".into()),
            Some(Err("browser closed".into())),
        );
        assert_eq!(tested["enabled"], false);
        assert_eq!(tested["extensionId"], "eephfmagafmglkahpommaflgnepcaijl");
        assert_eq!(tested["test"]["ok"], false);
        assert_eq!(tested["test"]["detail"], "browser closed");
        assert!(tested["test"].get("reason").is_none());

        let closed = surf_status_body(
            SurfPackage {
                installed: true,
                enabled: true,
            },
            &browsers,
            None,
            Some(Err("Error: Socket connect failed: Socket not found.".into())),
        );
        assert_eq!(closed["test"]["reason"], "browser_closed");

        let working = status_report(
            SurfPackage {
                installed: true,
                enabled: true,
            },
            [false],
            None,
            Some(Ok(())),
        );
        assert!(!working.snap);
        assert_eq!(working.test_ok, Some(true));
        assert!(working.test_detail.is_none());
    }
}
