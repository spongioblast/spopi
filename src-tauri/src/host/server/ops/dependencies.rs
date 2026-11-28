// ABOUTME: Host operations that test and install npm and the browser, and that set up Surf.
// ABOUTME: Phone clients are refused; these run only on the desktop.

use super::super::{HostState, OpError};
use crate::dependencies::agent_browser::{enabled_from_pref, PREF};
use crate::dependencies::browsers::{detect_browsers, spawn_extensions_page};
use crate::dependencies::check::check_dependencies;
use crate::dependencies::exec::run_capture;
use crate::dependencies::jobs::{command_for, JobKind};
use crate::packages::surf::{
    allowed_connect_browser, probe_connection, registered_extension_id, surf_cli,
    surf_package_state, surf_status_body, valid_extension_id, SurfPackage,
};
use crate::pi::binary::pi_agent_dir;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

pub(crate) async fn dispatch(
    state: &HostState,
    request_id: &str,
    operation: &str,
    frame: &Value,
) -> Result<Value, OpError> {
    match operation {
        "check_dependencies" => {
            let quick = frame.get("quick").and_then(Value::as_bool).unwrap_or(false);
            let report = check_dependencies(
                quick,
                &state.pi_launch.static_dir,
                agent_browser_enabled(state),
            )
            .await;
            let report = serde_json::to_value(report)
                .map_err(|error| ("check_dependencies_failed", error.to_string()))?;
            Ok(json!({
                "type": "host_response",
                "requestId": request_id,
                "operation": "check_dependencies",
                "report": report,
            }))
        }
        "start_dependency_install" => {
            let kind = job_kind(frame)?;
            let command = command_for(kind, &state.pi_launch.static_dir).map_err(|error| {
                if error == "not_supported" {
                    (
                        "not_supported",
                        "Node.js cannot be installed from SPOPI on this system".to_string(),
                    )
                } else {
                    ("dependency_install_failed", error)
                }
            })?;
            let job = state.dependency_jobs.start(kind, command).await;
            Ok(json!({
                "type": "host_response",
                "requestId": request_id,
                "operation": "start_dependency_install",
                "job": job,
            }))
        }
        "dependency_install_status" => {
            let kind = job_kind(frame)?;
            let job = state.dependency_jobs.snapshot(kind);
            Ok(json!({
                "type": "host_response",
                "requestId": request_id,
                "operation": "dependency_install_status",
                "job": job,
            }))
        }
        "cancel_dependency_install" => {
            let kind = job_kind(frame)?;
            let cancelled = state.dependency_jobs.cancel(kind);
            Ok(json!({
                "type": "host_response",
                "requestId": request_id,
                "operation": "cancel_dependency_install",
                "cancelled": cancelled,
            }))
        }
        "surf_extension_path" => {
            let cli = surf_program()?;
            let captured = run_capture(
                &cli,
                &["extension-path".to_string()],
                Some(&crate::pi::binary::build_augmented_path()),
                Duration::from_secs(10),
            )
            .await
            .map_err(|error| ("surf_extension_path_failed", error))?;
            if !captured.status_ok {
                return Err(OpError::new(
                    "surf_extension_path_failed",
                    tail(&captured.stderr, &captured.stdout),
                ));
            }
            let path = captured
                .stdout
                .lines()
                .map(str::trim)
                .rfind(|line| !line.is_empty())
                .unwrap_or("")
                .to_string();
            if !Path::new(&path).is_dir() {
                return Err(OpError::new(
                    "surf_extension_path_failed",
                    format!("Surf extension folder was not found: {path}"),
                ));
            }
            Ok(json!({
                "type": "host_response",
                "requestId": request_id,
                "operation": "surf_extension_path",
                "path": path,
            }))
        }
        "surf_connect" => {
            let extension_id = frame
                .get("extensionId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !valid_extension_id(extension_id) {
                return Err(OpError::new(
                    "invalid_extension_id",
                    "An extension ID is 32 letters from a to p",
                ));
            }
            let browser = frame
                .get("browser")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !allowed_connect_browser(browser) {
                return Err(OpError::new(
                    "unknown_browser",
                    "That browser is not supported",
                ));
            }
            let cli = surf_program()?;
            let captured = run_capture(
                &cli,
                &[
                    "install".into(),
                    extension_id.into(),
                    "--browser".into(),
                    browser.into(),
                ],
                Some(&crate::pi::binary::build_augmented_path()),
                Duration::from_secs(60),
            )
            .await
            .map_err(|error| ("surf_connect_failed", error))?;
            let lines = output_lines(&captured.stdout, &captured.stderr);
            Ok(json!({
                "type": "host_response",
                "requestId": request_id,
                "operation": "surf_connect",
                "ok": captured.status_ok,
                "lines": lines,
            }))
        }
        "surf_status" => {
            let test = frame.get("test").and_then(Value::as_bool).unwrap_or(false);
            let browsers = detect_browsers();
            let agent_dir = pi_agent_dir();
            let package = agent_dir
                .as_deref()
                .map(surf_package_state)
                .unwrap_or(SurfPackage {
                    installed: false,
                    enabled: false,
                });
            let extension_id =
                registered_extension_id(browsers.iter().map(|browser| browser.id.as_str()));
            let probed = if test {
                Some(match agent_dir.as_deref().and_then(surf_cli) {
                    Some(cli) => probe_connection(&cli).await,
                    None => Err("Surf is not installed".into()),
                })
            } else {
                None
            };
            let mut body = surf_status_body(package, &browsers, extension_id, probed);
            if let Some(object) = body.as_object_mut() {
                object.insert("type".into(), Value::from("host_response"));
                object.insert("requestId".into(), Value::from(request_id));
                object.insert("operation".into(), Value::from("surf_status"));
            }
            Ok(body)
        }
        "open_browser_extensions" => {
            let id = frame
                .get("browser")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let browsers = detect_browsers();
            let Some(browser) = browsers.iter().find(|browser| browser.id == id) else {
                return Err(OpError::new(
                    "unknown_browser",
                    "That browser is not installed",
                ));
            };
            spawn_extensions_page(browser)
                .map_err(|error| ("open_browser_extensions_failed", error))?;
            Ok(json!({
                "type": "host_response",
                "requestId": request_id,
                "operation": "open_browser_extensions",
                "ok": true,
            }))
        }
        _ => Err(OpError::new(
            "host_operation_unimplemented",
            "Host operation is not implemented on protocol v2",
        )),
    }
}

fn job_kind(frame: &Value) -> Result<JobKind, OpError> {
    frame
        .get("kind")
        .and_then(Value::as_str)
        .and_then(JobKind::parse)
        .ok_or_else(|| OpError::new("invalid_request", "kind must be browser or node"))
}

fn agent_browser_enabled(state: &HostState) -> bool {
    let Some(metadata) = &state.metadata else {
        return true;
    };
    let Ok(store) = metadata.lock() else {
        return true;
    };
    let saved = store.preference_get(PREF).ok().flatten();
    enabled_from_pref(saved.as_ref())
}

fn surf_program() -> Result<std::path::PathBuf, OpError> {
    let dir = pi_agent_dir()
        .ok_or_else(|| OpError::new("surf_not_installed", "Pi's agent folder was not found"))?;
    surf_cli(&dir).ok_or_else(|| OpError::new("surf_not_installed", "Surf is not installed"))
}

fn tail(stderr: &str, stdout: &str) -> String {
    let text = if stderr.trim().is_empty() {
        stdout
    } else {
        stderr
    };
    text.lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .unwrap_or("Surf failed")
        .to_string()
}

fn output_lines(stdout: &str, stderr: &str) -> Vec<String> {
    stdout
        .lines()
        .chain(stderr.lines())
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}
