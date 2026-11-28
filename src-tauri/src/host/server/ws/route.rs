// ABOUTME: Routes a decoded Host frame to runtime, data, git, and host ops.
// ABOUTME: Composition only. Operation bodies live in ops/ and http/.

use super::super::ops;
use super::super::session_view::{annotate_live_sessions, messages_from_entries_response};
use super::super::{host_data_error, HostState, OpError};
use super::runtime_request_timeout;
use crate::data::{MessagePage, MessageWindow};
use crate::git::dispatch as git_dispatch;
use crate::host::router::{RoutedAction, PROTOCOL_VERSION};
use crate::pi::coordinator::{RuntimeSnapshot, RuntimeTarget};
use crate::platform::window_owner::OwnerId;
use serde_json::{json, Value};
use std::time::Duration;

/// A snapshot waits out one model decode. get_state on a local model can sit
/// for that long, so this matches the state-request deadline.
const SNAPSHOT_TIMEOUT: Duration = super::RUNTIME_STATE_REQUEST_TIMEOUT;

pub(crate) enum HostFrame {
    Value(Value),
    Text(String),
}

impl HostFrame {
    pub(crate) fn into_text(self) -> String {
        match self {
            HostFrame::Value(value) => value.to_string(),
            HostFrame::Text(text) => text,
        }
    }
}

pub(crate) async fn dispatch(
    action: RoutedAction,
    state: &HostState,
) -> Result<HostFrame, OpError> {
    if let RoutedAction::Data {
        ref request_id,
        ref frame,
        ..
    } = action
    {
        if frame.get("operation").and_then(Value::as_str) == Some("read_session_messages") {
            return read_session_messages_frame(state, request_id, frame).await;
        }
    }
    dispatch_value(action, state).await.map(HostFrame::Value)
}

async fn dispatch_value(action: RoutedAction, state: &HostState) -> Result<Value, OpError> {
    match action {
        RoutedAction::Runtime {
            client_id,
            request_id,
            frame,
        } => {
            if frame.get("type").and_then(Value::as_str) == Some("runtime_snapshot_request") {
                let session_id = frame
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .ok_or(("invalid_session", "sessionId is required".into()))?;
                let mut target = state
                    .runtimes
                    .target_for_session_id(session_id)
                    .ok_or(("runtime_not_found", "Runtime session is not running".into()))?;
                let state_response = state
                    .runtimes
                    .request(
                        &target,
                        json!({ "type": "get_state" }),
                        None,
                        SNAPSHOT_TIMEOUT,
                    )
                    .await
                    .map_err(|message| ("snapshot_failed", message))?;
                if target.session_id.starts_with("temporary-") {
                    if let Some(formal_session_id) = state_response
                        .pointer("/data/sessionId")
                        .and_then(Value::as_str)
                        .filter(|session_id| !session_id.is_empty())
                    {
                        target = state
                            .runtimes
                            .bind_session_id(&target, formal_session_id)
                            .map_err(|message| ("session_binding_failed", message))?;
                    }
                }
                let pi = state_response.get("data").cloned().unwrap_or(Value::Null);
                let hint_count = frame.get("messageCount").and_then(Value::as_u64);
                let hint_last = frame
                    .get("lastEntryId")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let host_snapshot = state
                    .runtimes
                    .snapshot(&target)
                    .map_err(|message| ("snapshot_failed", message))?;
                let omit = snapshot_omit(
                    &pi,
                    target.session_id.as_str(),
                    hint_count,
                    hint_last.as_deref(),
                );
                if let SnapshotOmit::Ready = omit {
                    return Ok(omitted_snapshot(&request_id, &target, &host_snapshot, pi));
                }
                if let SnapshotOmit::Probe(last_id) = omit {
                    if let Ok(probe) = state
                        .runtimes
                        .request(
                            &target,
                            json!({ "type": "get_entries", "since": last_id }),
                            None,
                            SNAPSHOT_TIMEOUT,
                        )
                        .await
                    {
                        if entries_probe_matches(&probe, &last_id) {
                            return Ok(omitted_snapshot(&request_id, &target, &host_snapshot, pi));
                        }
                    }
                }
                let entries_response = state
                    .runtimes
                    .request(
                        &target,
                        json!({ "type": "get_entries" }),
                        None,
                        SNAPSHOT_TIMEOUT,
                    )
                    .await
                    .map_err(|message| ("snapshot_failed", message))?;
                let messages = messages_from_entries_response(&entries_response);
                return Ok(json!({
                    "type": "runtime_snapshot",
                    "requestId": request_id,
                    "target": target,
                    "sequence": host_snapshot.sequence,
                    "state": {
                        "lifecycle": host_snapshot.state,
                        "pi": pi,
                        "messages": messages,
                    }
                }));
            }
            if frame.get("type").and_then(Value::as_str) == Some("runtime_capabilities_request") {
                return Ok(json!({
                    "type": "runtime_capabilities",
                    "requestId": request_id,
                    "protocolVersion": PROTOCOL_VERSION,
                    "nativeRpc": true,
                    "extensionUi": true,
                    "sessionTree": true,
                    "oauth": false,
                    "hostDataPlane": true,
                    "sourcePreservingFork": false,
                }));
            }
            if frame.get("type").and_then(Value::as_str) == Some("runtime_rebind_session_request") {
                let target: RuntimeTarget = serde_json::from_value(
                    frame
                        .get("target")
                        .cloned()
                        .ok_or(("invalid_target", "Runtime target is required".into()))?,
                )
                .map_err(|_| ("invalid_target", "Runtime target is invalid".into()))?;
                let new_session_id = frame
                    .get("newSessionId")
                    .and_then(Value::as_str)
                    .ok_or(("invalid_session_id", "newSessionId is required".into()))?;
                let rebound = state
                    .runtimes
                    .rebind_session_id(&target, new_session_id)
                    .map_err(|message| ("session_rebind_failed", message))?;
                return Ok(json!({
                    "type": "runtime_response",
                    "requestId": request_id,
                    "acceptance": "completed",
                    "response": { "success": true, "data": { "target": rebound } },
                }));
            }
            if frame.get("type").and_then(Value::as_str) != Some("runtime_request") {
                return Err(OpError::new(
                    "unsupported_runtime_request",
                    "Unsupported runtime request",
                ));
            }
            let target: RuntimeTarget = serde_json::from_value(
                frame
                    .get("target")
                    .cloned()
                    .ok_or(("invalid_target", "Runtime target is required".into()))?,
            )
            .map_err(|_| ("invalid_target", "Runtime target is invalid".into()))?;
            let command = frame
                .get("command")
                .cloned()
                .ok_or(("invalid_command", "Runtime command is required".into()))?;
            if command.get("type").and_then(Value::as_str) == Some("extension_ui_response") {
                let request_key = command
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let by = state
                    .router
                    .lock()
                    .ok()
                    .and_then(|router| router.client_kind(&client_id))
                    .map(|kind| match kind {
                        crate::host::router::ClientKind::Remote { name, .. } => name,
                        crate::host::router::ClientKind::Desktop => "desktop".into(),
                    })
                    .unwrap_or_else(|| "desktop".into());
                if !state.phone.claim_answer(&request_key) {
                    state.phone.release_answer(&request_key);
                    let _ = state.fanout.send(json!({
                        "type": "extension_ui_resolved",
                        "id": request_key,
                        "by": by,
                    }));
                    return Ok(json!({
                        "type": "runtime_response",
                        "requestId": request_id,
                        "acceptance": "completed",
                        "response": { "success": false, "resolved": true },
                    }));
                }
                state
                    .runtimes
                    .respond_extension_ui(&target, command)
                    .await
                    .map_err(|message| ("dialog_response_failed", message))?;
                state.phone.release_answer(&request_key);
                let _ = state.fanout.send(json!({
                    "type": "extension_ui_resolved",
                    "id": request_key,
                    "by": by,
                }));
                return Ok(json!({
                    "type": "runtime_response",
                    "requestId": request_id,
                    "acceptance": "completed",
                    "response": { "success": true },
                }));
            }
            let idempotency_key = frame.get("idempotencyKey").and_then(Value::as_str);
            if let Ok(mut owners) = state.session_owners.lock() {
                owners.insert(target.clone(), client_id);
            }
            let response = state
                .runtimes
                .request(
                    &target,
                    command.clone(),
                    idempotency_key,
                    runtime_request_timeout(&command),
                )
                .await
                .map_err(|message| ("runtime_request_failed", message))?;
            Ok(json!({
                "type": "runtime_response",
                "requestId": request_id,
                "acceptance": "accepted",
                "response": response,
            }))
        }
        RoutedAction::Git {
            client_id,
            request_id,
            frame,
        } => {
            git_dispatch(
                &state.git_service,
                &state.data,
                &state.git_events,
                &client_id,
                &request_id,
                &frame,
            )
            .await
        }
        RoutedAction::Terminal {
            client_id,
            request_id,
            frame,
        } => {
            let workspace_id = frame
                .get("workspaceId")
                .and_then(Value::as_str)
                .ok_or(("invalid_workspace", "workspaceId is required".into()))?;
            let workspace_root = state
                .data
                .workspace_root_path(workspace_id)
                .map_err(host_data_error)?;
            let payload = frame
                .get("payload")
                .ok_or(("invalid_terminal_command", "payload is required".into()))?;
            let owner = OwnerId::from_client_id(&client_id);
            let mut response = state
                .terminal_manager
                .dispatch(&owner, &workspace_root, payload)
                .map_err(|message| ("terminal_command_failed", message))?;
            if let Some(object) = response.as_object_mut() {
                object.insert("requestId".into(), Value::String(request_id));
            }
            Ok(response)
        }
        RoutedAction::Host {
            client_id,
            request_id,
            operation,
            frame,
            ..
        } => {
            ops::dispatch::dispatch_host_operation(
                state,
                &client_id,
                &request_id,
                &operation,
                &frame,
            )
            .await
        }
        RoutedAction::Data {
            request_id, frame, ..
        } => match frame.get("operation").and_then(Value::as_str) {
            Some("list_files") => {
                let workspace_id = owned_workspace_id(&frame)?;
                let relative_path = frame
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let show_hidden = frame
                    .get("showHidden")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let data = state.data.clone();
                let entries = blocking_data(move || {
                    data.list_files(&workspace_id, &relative_path, show_hidden)
                })
                .await?;
                Ok(json!({
                    "type": "data_response",
                    "requestId": request_id,
                    "operation": "list_files",
                    "entries": entries,
                }))
            }
            Some("list_sessions") => {
                let workspace_id = owned_workspace_id(&frame)?;
                let data = state.data.clone();
                let sessions = blocking_data(move || data.list_sessions(&workspace_id)).await?;
                Ok(json!({
                    "type": "data_response",
                    "requestId": request_id,
                    "operation": "list_sessions",
                    "sessions": sessions,
                }))
            }
            Some("list_all_sessions") => {
                let workspace_id = owned_workspace_id(&frame)?;
                let data = state.data.clone();
                let sessions = blocking_data(move || data.list_all_sessions(&workspace_id)).await?;
                let mut sessions = serde_json::to_value(sessions)
                    .map_err(|error| ("serialization_failed", error.to_string()))?;
                if let Ok(statuses) = state.runtimes.statuses() {
                    annotate_live_sessions(&mut sessions, statuses);
                }
                Ok(json!({
                    "type": "data_response",
                    "requestId": request_id,
                    "operation": "list_all_sessions",
                    "sessions": sessions,
                }))
            }
            Some("list_launcher_sessions") => {
                let data = state.data.clone();
                let sessions = blocking_data(move || data.list_launcher_sessions()).await?;
                let mut sessions = serde_json::to_value(sessions)
                    .map_err(|error| ("serialization_failed", error.to_string()))?;
                if let Ok(statuses) = state.runtimes.statuses() {
                    annotate_live_sessions(&mut sessions, statuses);
                }
                Ok(json!({
                    "type": "data_response",
                    "requestId": request_id,
                    "operation": "list_launcher_sessions",
                    "sessions": sessions,
                }))
            }
            Some("search_sessions") => {
                let workspace_id = owned_workspace_id(&frame)?;
                let query = frame
                    .get("query")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let data = state.data.clone();
                let results =
                    blocking_data(move || data.search_sessions(&workspace_id, &query)).await?;
                Ok(json!({
                    "type": "data_response",
                    "requestId": request_id,
                    "operation": "search_sessions",
                    "results": results,
                }))
            }
            Some("cost_dashboard") => {
                let workspace_id = owned_workspace_id(&frame)?;
                let data = state.data.clone();
                let dashboard = blocking_data(move || data.cost_dashboard(&workspace_id)).await?;
                Ok(json!({
                    "type": "data_response",
                    "requestId": request_id,
                    "operation": "cost_dashboard",
                    "dashboard": dashboard,
                }))
            }
            Some("workspace_info") => {
                let workspace_id = owned_workspace_id(&frame)?;
                let data = state.data.clone();
                let info = blocking_data(move || data.workspace_info(&workspace_id)).await?;
                Ok(json!({
                    "type": "data_response",
                    "requestId": request_id,
                    "operation": "workspace_info",
                    "info": info,
                }))
            }
            _ => Err(OpError::new(
                "unknown_data_operation",
                "Unsupported data operation",
            )),
        },
        RoutedAction::Subscribe { request_id, .. } => Ok(json!({
            "type": "runtime_subscribed",
            "requestId": request_id,
        })),
    }
}

async fn read_session_messages_frame(
    state: &HostState,
    request_id: &str,
    frame: &Value,
) -> Result<HostFrame, OpError> {
    let workspace_id = owned_workspace_id(frame)?;
    let session_id = owned_session_id(frame)?;
    let window = owned_message_window(frame);
    let data = state.data.clone();
    let request_id = request_id.to_owned();
    let text = blocking_data(move || match window {
        None => {
            let messages = data.read_session_messages_json(&workspace_id, &session_id)?;
            Ok(messages_response_json(&request_id, &messages))
        }
        Some(window) => {
            let view = match &window {
                OwnedWindow::Tail => MessageWindow::Tail,
                OwnedWindow::Before(id) => MessageWindow::BeforeEntry(id),
                OwnedWindow::Around(id) => MessageWindow::AroundEntry(id),
                OwnedWindow::Query(query) => MessageWindow::AroundQuery(query),
            };
            let page = data.read_session_message_page(&workspace_id, &session_id, view)?;
            Ok(message_page_json(&request_id, &page))
        }
    })
    .await?;
    Ok(HostFrame::Text(text))
}

enum OwnedWindow {
    Tail,
    Before(String),
    Around(String),
    Query(String),
}

fn owned_message_window(frame: &Value) -> Option<OwnedWindow> {
    if let Some(query) = frame.get("aroundQuery").and_then(Value::as_str) {
        if !query.is_empty() {
            return Some(OwnedWindow::Query(query.to_owned()));
        }
    }
    if let Some(id) = frame.get("aroundEntryId").and_then(Value::as_str) {
        if !id.is_empty() {
            return Some(OwnedWindow::Around(id.to_owned()));
        }
    }
    if let Some(id) = frame.get("beforeEntryId").and_then(Value::as_str) {
        if !id.is_empty() {
            return Some(OwnedWindow::Before(id.to_owned()));
        }
    }
    if frame.get("tail").and_then(Value::as_bool) == Some(true) {
        return Some(OwnedWindow::Tail);
    }
    None
}

fn message_page_json(request_id: &str, page: &MessagePage) -> String {
    let request_id = serde_json::to_string(request_id).unwrap_or_else(|_| "\"\"".to_owned());
    format!(
        concat!(
            "{{\"lastEntryId\":{last},\"messageCount\":{count},\"messages\":{messages},",
            "\"operation\":\"read_session_messages\",\"rangeEnd\":{end},\"rangeStart\":{start},",
            "\"requestId\":{request},\"totalMessages\":{total},\"totalTurns\":{turns},",
            "\"totalUsers\":{users},\"turnsBefore\":{turns_before},\"type\":\"data_response\",",
            "\"usersBefore\":{users_before}}}"
        ),
        last = serde_json::to_string(&page.last_entry_id).unwrap_or_else(|_| "\"\"".to_owned()),
        count = page.message_count,
        messages = page.messages_json,
        end = page.range_end,
        start = page.range_start,
        request = request_id,
        total = page.total_messages,
        turns = page.total_turns,
        users = page.total_users,
        turns_before = page.turns_before,
        users_before = page.users_before,
    )
}

/// Same object `json!` would emit: serde sorts object keys.
fn messages_response_json(request_id: &str, messages_json: &str) -> String {
    let request_id = serde_json::to_string(request_id).unwrap_or_else(|_| "\"\"".to_owned());
    let mut out = String::with_capacity(messages_json.len() + request_id.len() + 64);
    out.push_str("{\"messages\":");
    out.push_str(messages_json);
    out.push_str(",\"operation\":\"read_session_messages\",\"requestId\":");
    out.push_str(&request_id);
    out.push_str(",\"type\":\"data_response\"}");
    out
}

fn owned_workspace_id(frame: &Value) -> Result<String, OpError> {
    frame
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| OpError::new("invalid_workspace", "workspaceId is required"))
}

enum SnapshotOmit {
    No,
    Ready,
    Probe(String),
}

/// Skip `get_entries` only when Pi's cheap state agrees with the disk chain.
/// Anything missing or a live run falls through to the full snapshot.
fn snapshot_omit(
    pi: &Value,
    session_id: &str,
    hint_count: Option<u64>,
    hint_last: Option<&str>,
) -> SnapshotOmit {
    if pi.get("isStreaming").and_then(Value::as_bool) != Some(false) {
        return SnapshotOmit::No;
    }
    if pi.get("isCompacting").and_then(Value::as_bool) != Some(false) {
        return SnapshotOmit::No;
    }
    if pi.get("pendingMessageCount").and_then(Value::as_u64) != Some(0) {
        return SnapshotOmit::No;
    }
    if pi.get("sessionId").and_then(Value::as_str) != Some(session_id) {
        return SnapshotOmit::No;
    }
    // Pi's messageCount is the compacted context, not the branch length, so it
    // cannot be compared with the disk chain. The leaf probe is the comparison.
    if let Some(last) = hint_last {
        if !last.is_empty() {
            return SnapshotOmit::Probe(last.to_owned());
        }
    }
    if hint_count == Some(0) && pi.get("messageCount").and_then(Value::as_u64) == Some(0) {
        return SnapshotOmit::Ready;
    }
    SnapshotOmit::No
}

fn entries_probe_matches(response: &Value, last_id: &str) -> bool {
    if response.get("success").and_then(Value::as_bool) != Some(true) {
        return false;
    }
    let Some(entries) = response.pointer("/data/entries").and_then(Value::as_array) else {
        return false;
    };
    if !entries.is_empty() {
        return false;
    }
    response.pointer("/data/leafId").and_then(Value::as_str) == Some(last_id)
}

fn omitted_snapshot(
    request_id: &str,
    target: &RuntimeTarget,
    host_snapshot: &RuntimeSnapshot,
    pi: Value,
) -> Value {
    json!({
        "type": "runtime_snapshot",
        "requestId": request_id,
        "target": target,
        "sequence": host_snapshot.sequence,
        "state": {
            "lifecycle": host_snapshot.state,
            "pi": pi,
            "messagesOmitted": true,
            "compaction": { "status": "idle" },
        }
    })
}

fn owned_session_id(frame: &Value) -> Result<String, OpError> {
    frame
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| OpError::new("invalid_session", "sessionId is required"))
}

/// Disk scans stay off the async runtime. The caller maps host data errors.
async fn blocking_data<T>(
    work: impl FnOnce() -> Result<T, crate::data::HostDataError> + Send + 'static,
) -> Result<T, OpError>
where
    T: Send + 'static,
{
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(error.into()),
        Err(error) => Err(OpError::new("data_task_failed", error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        entries_probe_matches, message_page_json, messages_response_json, snapshot_omit,
        SnapshotOmit,
    };
    use crate::data::MessagePage;
    use serde_json::{json, Value};

    #[test]
    fn session_message_frame_matches_the_data_response_object() {
        let messages = json!([
            {"role": "user", "content": "hi", "entryId": "u"},
            {"role": "toolResult", "content": "body } \"keep\""}
        ]);
        let messages_json = serde_json::to_string(&messages).unwrap();
        let frame = messages_response_json("req\"1", &messages_json);
        let parsed: Value = serde_json::from_str(&frame).unwrap();
        let expected = json!({
            "type": "data_response",
            "requestId": "req\"1",
            "operation": "read_session_messages",
            "messages": messages,
        });
        assert_eq!(parsed, expected);
        assert_eq!(frame, expected.to_string());
    }

    #[test]
    fn a_quiet_matching_chain_skips_entries_and_a_live_run_does_not() {
        let quiet = json!({
            "isStreaming": false,
            "isCompacting": false,
            "pendingMessageCount": 0,
            "sessionId": "s",
            "messageCount": 4
        });
        assert!(matches!(
            snapshot_omit(&quiet, "s", Some(4), Some("leaf")),
            SnapshotOmit::Probe(id) if id == "leaf"
        ));
        let streaming = json!({
            "isStreaming": true,
            "isCompacting": false,
            "pendingMessageCount": 0,
            "sessionId": "s",
            "messageCount": 4
        });
        assert!(matches!(
            snapshot_omit(&streaming, "s", Some(4), Some("leaf")),
            SnapshotOmit::No
        ));
        let compacted = json!({
            "isStreaming": false,
            "isCompacting": false,
            "pendingMessageCount": 0,
            "sessionId": "s",
            "messageCount": 108
        });
        assert!(matches!(
            snapshot_omit(&compacted, "s", Some(6676), Some("leaf")),
            SnapshotOmit::Probe(id) if id == "leaf"
        ));
        let empty = json!({
            "isStreaming": false,
            "isCompacting": false,
            "pendingMessageCount": 0,
            "sessionId": "s",
            "messageCount": 0
        });
        assert!(matches!(
            snapshot_omit(&empty, "s", Some(0), None),
            SnapshotOmit::Ready
        ));
        let probe = json!({"success": true, "data": {"entries": [], "leafId": "leaf"}});
        assert!(entries_probe_matches(&probe, "leaf"));
        let moved = json!({"success": true, "data": {"entries": [{"id": "x"}], "leafId": "x"}});
        assert!(!entries_probe_matches(&moved, "leaf"));
    }

    #[test]
    fn a_message_page_frame_keeps_the_slice_and_the_counts() {
        let page = MessagePage {
            messages_json: r#"[{"role":"user","entryId":"u"}]"#.to_owned(),
            range_start: 4,
            range_end: 20,
            total_messages: 100,
            total_users: 40,
            total_turns: 40,
            users_before: 4,
            turns_before: 4,
            message_count: 90,
            last_entry_id: "leaf".to_owned(),
        };
        let parsed: Value = serde_json::from_str(&message_page_json("r", &page)).unwrap();
        assert_eq!(parsed["type"], "data_response");
        assert_eq!(parsed["operation"], "read_session_messages");
        assert_eq!(parsed["rangeStart"], 4);
        assert_eq!(parsed["totalMessages"], 100);
        assert_eq!(parsed["messageCount"], 90);
        assert_eq!(parsed["lastEntryId"], "leaf");
        assert_eq!(parsed["messages"][0]["entryId"], "u");
        assert_eq!(parsed["usersBefore"], 4);
    }
}
