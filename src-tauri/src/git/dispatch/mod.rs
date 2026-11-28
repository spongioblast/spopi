// ABOUTME: Routes git WebSocket frames to the read, history, write, and remote handlers.
// ABOUTME: The command body runs on a blocking worker so git does not stall the async runtime.

mod history;
mod reads;
mod remotes;
mod writes;

use super::GitService;
use crate::data::HostDataPlane;
use crate::host::op_error::OpError;
use serde_json::{json, Value};
use std::path::PathBuf;
use tokio::sync::broadcast;

type DispatchResult = Result<Value, OpError>;

struct GitRequest<'a> {
    service: &'a GitService,
    events: &'a broadcast::Sender<(String, Value)>,
    owner: &'a str,
    request_id: &'a str,
    frame: &'a Value,
    root: PathBuf,
}

impl GitRequest<'_> {
    fn ack(&self) -> Value {
        json!({
            "type": "git_command_ack",
            "requestId": self.request_id,
        })
    }
}

fn command_failed(error: String) -> OpError {
    OpError::new("git_command_failed", error)
}

fn execute(request: GitRequest<'_>) -> DispatchResult {
    if request.frame.get("type").and_then(Value::as_str) == Some("git_ai_commit_message") {
        return reads::ai_commit_message(&request);
    }
    let command = request
        .frame
        .pointer("/command/type")
        .and_then(Value::as_str)
        .unwrap_or("status");
    match command {
        "status" => reads::status(&request),
        "diff" => reads::diff(&request),
        "file_at_head" => reads::file_at_head(&request),
        "log" => history::log(&request),
        "log_detail" => history::log_detail(&request),
        "commit_diff" => history::commit_diff(&request),
        "stage" | "unstage" | "discard" => writes::write_paths(&request, command),
        "commit" => writes::commit(request),
        "fetch" => remotes::fetch(&request),
        "pull" => remotes::pull(&request),
        "branches" => remotes::branches(&request),
        "init" => remotes::init(&request),
        "checkout" => remotes::checkout(&request),
        "remotes" => remotes::list_remotes(&request),
        "remote_add" | "remote_set_url" | "remote_remove" => {
            remotes::edit_remote(&request, command)
        }
        // Push starts its own worker and returns immediately. A blocking
        // worker has no Tokio context, so this arm is not used.
        "push" => Err(command_failed("push must start on the async task".into())),
        _ => Err(command_failed("unsupported Git command".into())),
    }
}

pub(crate) async fn dispatch(
    service: &GitService,
    data: &HostDataPlane,
    events: &broadcast::Sender<(String, Value)>,
    client_id: &str,
    request_id: &str,
    frame: &Value,
) -> DispatchResult {
    let workspace_id = frame
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or(("invalid_workspace", "workspaceId is required".into()))?;
    let root = data.workspace_root_path(workspace_id).map_err(|error| {
        (
            "workspace_not_found",
            format!("Cannot resolve workspace: {error:?}"),
        )
    })?;
    let service = service.clone();
    let events = events.clone();
    let owner = client_id.to_owned();
    let request_id = request_id.to_owned();
    let frame = frame.clone();
    // Push already returns at once and runs git on its own blocking worker.
    // That spawn needs this task's runtime.
    let push = frame.get("type").and_then(Value::as_str) != Some("git_ai_commit_message")
        && frame.pointer("/command/type").and_then(Value::as_str) == Some("push");
    if push {
        return remotes::push(GitRequest {
            service: &service,
            events: &events,
            owner: &owner,
            request_id: &request_id,
            frame: &frame,
            root,
        });
    }
    match tokio::task::spawn_blocking(move || {
        execute(GitRequest {
            service: &service,
            events: &events,
            owner: &owner,
            request_id: &request_id,
            frame: &frame,
            root,
        })
    })
    .await
    {
        Ok(result) => result,
        Err(error) => {
            log::error!("[spopi-host] git dispatch worker failed: {error}");
            Err(command_failed("git command failed".into()))
        }
    }
}
