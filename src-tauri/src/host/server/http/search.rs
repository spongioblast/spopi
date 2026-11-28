// ABOUTME: HTTP workspace search on the loopback host.
// ABOUTME: /api/search stays off the websocket engine scrape.

use super::super::{api_error, host_data_http_error, HostState};
use crate::data::workspace_search::{
    search_workspace, SearchOptions, INVALID_REGEX, REGEX_NEEDS_RIPGREP,
};
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub workspace_id: String,
    pub q: String,
    /// Case-sensitive when true. Absent means case-insensitive.
    #[serde(default)]
    pub case: bool,
    /// Whole word when true.
    #[serde(default)]
    pub word: bool,
    /// Regular expression when true. Absent means a literal query.
    #[serde(default)]
    pub regex: bool,
    /// Names only when `1` or `true`. Absent searches names and file contents.
    #[serde(default)]
    pub names: String,
}

fn names_only_param(value: &str) -> bool {
    value == "1" || value.eq_ignore_ascii_case("true")
}

pub async fn search_handler(
    State(state): State<Arc<HostState>>,
    Query(query): Query<SearchQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let root = state
        .data
        .workspace_root_path(&query.workspace_id)
        .map_err(host_data_http_error)?;
    let needle = query.q;
    let options = SearchOptions {
        case_sensitive: query.case,
        whole_word: query.word,
        regex: query.regex,
        names: names_only_param(&query.names),
    };
    let result = tokio::task::spawn_blocking(move || search_workspace(&root, &needle, &options))
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "search_join_failed"))?
        .map_err(|error| {
            let code = match error.as_str() {
                REGEX_NEEDS_RIPGREP => REGEX_NEEDS_RIPGREP,
                INVALID_REGEX => INVALID_REGEX,
                _ => "search_failed",
            };
            api_error(StatusCode::BAD_REQUEST, code)
        })?;
    serde_json::to_value(result)
        .map(Json)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "serialization_failed"))
}

#[cfg(test)]
mod tests {
    use super::{names_only_param, SearchQuery};

    #[test]
    fn names_query_is_only_one_or_true() {
        assert!(names_only_param("1"));
        assert!(names_only_param("true"));
        assert!(names_only_param("TRUE"));
        assert!(!names_only_param(""));
        assert!(!names_only_param("0"));
        assert!(!names_only_param("false"));
        assert!(!names_only_param("yes"));
    }

    #[test]
    fn search_query_reads_names_from_json() {
        let query: SearchQuery = serde_json::from_value(serde_json::json!({
            "workspaceId": "w",
            "q": "a",
            "names": "1"
        }))
        .unwrap();
        assert!(names_only_param(&query.names));
        let absent: SearchQuery = serde_json::from_value(serde_json::json!({
            "workspaceId": "w",
            "q": "a"
        }))
        .unwrap();
        assert_eq!(absent.names, "");
        assert!(!names_only_param(&absent.names));
    }
}
