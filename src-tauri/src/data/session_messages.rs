// ABOUTME: Turns a Pi session JSONL file into the message chain the chat loads.
// ABOUTME: Caches that JSON by path, length, and mtime so a reopen does not reparse.

use super::{metadata_modified_at_ms, session_lines, HostDataError, HostDataPlane};
use serde::Deserialize;
use serde::Deserializer;
use serde_json::value::RawValue;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, MutexGuard};

const MAX_CACHED_SESSIONS: usize = 4;
const MAX_CACHED_BYTES: usize = 160 * 1024 * 1024;

struct CachedSessionMessages {
    path: PathBuf,
    len: u64,
    modified_at_ms: u128,
    chain: Arc<Chain>,
}

/// One element of the cached message chain, located inside `Chain::json`.
#[derive(Clone)]
struct ChainSpan {
    start: u32,
    end: u32,
    entry_id: String,
    user: bool,
    /// A Pi `messageCount` row: a user, assistant, or tool result. Nulls and context edits are not.
    counts_as_message: bool,
}

struct Chain {
    json: Arc<str>,
    spans: Vec<ChainSpan>,
    message_count: u32,
    user_count: u32,
    turn_count: u32,
    last_entry_id: String,
}

/// Which slice of a cached chain a caller asked for. Absent fields keep the full-array response.
#[derive(Clone, Copy)]
pub(crate) enum MessageWindow<'a> {
    Tail,
    BeforeEntry(&'a str),
    AroundEntry(&'a str),
    AroundQuery(&'a str),
}

/// A page of the chain plus the counts the UI needs without holding the rest.
pub(crate) struct MessagePage {
    pub messages_json: String,
    pub range_start: usize,
    pub range_end: usize,
    pub total_messages: usize,
    pub total_users: u32,
    pub total_turns: u32,
    pub users_before: u32,
    pub turns_before: u32,
    pub message_count: u32,
    pub last_entry_id: String,
}

pub(crate) struct SessionMessageCache {
    entries: VecDeque<CachedSessionMessages>,
    bytes: usize,
    max_entries: usize,
    max_bytes: usize,
    #[cfg(test)]
    parses: u64,
}

impl Default for SessionMessageCache {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionMessageCache {
    pub(crate) fn new() -> Self {
        Self::with_limits(MAX_CACHED_SESSIONS, MAX_CACHED_BYTES)
    }

    fn with_limits(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            entries: VecDeque::new(),
            bytes: 0,
            max_entries,
            max_bytes,
            #[cfg(test)]
            parses: 0,
        }
    }

    fn get(&mut self, path: &Path, len: u64, modified_at_ms: u128) -> Option<Arc<Chain>> {
        let index = self.entries.iter().position(|entry| {
            entry.path == path && entry.len == len && entry.modified_at_ms == modified_at_ms
        })?;
        let entry = self.entries.remove(index)?;
        let chain = Arc::clone(&entry.chain);
        self.entries.push_front(entry);
        Some(chain)
    }

    fn insert(&mut self, path: PathBuf, len: u64, modified_at_ms: u128, chain: Arc<Chain>) {
        self.forget(&path);
        self.bytes = self.bytes.saturating_add(chain.json.len());
        self.entries.push_front(CachedSessionMessages {
            path,
            len,
            modified_at_ms,
            chain,
        });
        self.evict();
    }

    fn forget(&mut self, path: &Path) {
        let mut kept = VecDeque::new();
        let mut bytes = 0usize;
        for entry in self.entries.drain(..) {
            if entry.path == path {
                continue;
            }
            bytes = bytes.saturating_add(entry.chain.json.len());
            kept.push_back(entry);
        }
        self.entries = kept;
        self.bytes = bytes;
    }

    /// Drop the oldest chats until the count and the byte budget both hold.
    /// One chain larger than the budget stays: that is the file just opened.
    fn evict(&mut self) {
        while self.entries.len() > self.max_entries
            || (self.bytes > self.max_bytes && self.entries.len() > 1)
        {
            let Some(old) = self.entries.pop_back() else {
                break;
            };
            self.bytes = self.bytes.saturating_sub(old.chain.json.len());
        }
    }
}

impl HostDataPlane {
    /// Read session messages directly from the on-disk JSONL file, bypassing
    /// the Pi runtime process. Returns messages in the same format that Pi's
    /// `get_messages` command returns. This is a fast path for session switching:
    /// the UI can render historical messages immediately while the Pi process
    /// warms up in the background.
    ///
    /// For sessions with branched history (forks), this traces back from the
    /// last message in the file (the tip of the current branch) to reconstruct
    /// the correct message chain.
    // Reads Pi's session JSONL directly: no runtime is alive for closed sessions and no RPC lists them.
    #[cfg(test)]
    pub fn read_session_messages(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> Result<Vec<serde_json::Value>, HostDataError> {
        let json = self.read_session_messages_json(workspace_id, session_id)?;
        serde_json::from_str(&json).map_err(|error| HostDataError::Io(error.to_string()))
    }

    /// The message chain as a JSON array. A repeat call for an unchanged file
    /// returns the same allocation.
    pub(crate) fn read_session_messages_json(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> Result<Arc<str>, HostDataError> {
        Ok(Arc::clone(&self.load_chain(workspace_id, session_id)?.json))
    }

    /// One batch of the cached chain. The full array stays in the cache.
    pub(crate) fn read_session_message_page(
        &self,
        workspace_id: &str,
        session_id: &str,
        window: MessageWindow<'_>,
    ) -> Result<MessagePage, HostDataError> {
        let chain = self.load_chain(workspace_id, session_id)?;
        Ok(page_of(&chain, window))
    }

    fn load_chain(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> Result<Arc<Chain>, HostDataError> {
        let path = self
            .resolve_session_path(workspace_id, session_id)?
            .ok_or_else(|| HostDataError::Io(format!("session {session_id} not found")))?;
        let key = cache_path(&path);
        let meta =
            std::fs::metadata(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        let len = meta.len();
        let modified_at_ms = metadata_modified_at_ms(&meta);
        {
            let mut cache = self.message_cache()?;
            if let Some(hit) = cache.get(&key, len, modified_at_ms) {
                return Ok(hit);
            }
            #[cfg(test)]
            {
                cache.parses += 1;
            }
        }
        let chain = Arc::new(messages_chain_from_path(&path)?);
        let meta_after =
            std::fs::metadata(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        if meta_after.len() == len && metadata_modified_at_ms(&meta_after) == modified_at_ms {
            self.message_cache()?
                .insert(key, len, modified_at_ms, Arc::clone(&chain));
        }
        Ok(chain)
    }

    pub(crate) fn forget_cached_session_messages(&self, path: &Path) {
        if let Ok(mut cache) = self.message_cache() {
            cache.forget(&cache_path(path));
        }
    }

    fn message_cache(&self) -> Result<MutexGuard<'_, SessionMessageCache>, HostDataError> {
        self.session_message_cache
            .lock()
            .map_err(|_| HostDataError::Io("session message cache poisoned".into()))
    }

    #[cfg(test)]
    pub(crate) fn session_message_parses(&self) -> Result<u64, HostDataError> {
        Ok(self.message_cache()?.parses)
    }
}

fn cache_path(path: &Path) -> PathBuf {
    super::paths::canonical_path(path).unwrap_or_else(|_| path.to_path_buf())
}

fn messages_chain_from_path(path: &Path) -> Result<Chain, HostDataError> {
    let file = std::fs::File::open(path).map_err(|error| HostDataError::Io(error.to_string()))?;
    let lines: Vec<String> = session_lines(file).collect();
    Ok(chain_from_lines(lines.iter().map(String::as_str)))
}

#[cfg(test)]
fn messages_json_from_lines<'a>(lines: impl IntoIterator<Item = &'a str>) -> String {
    chain_from_lines(lines).json.to_string()
}

fn chain_from_lines<'a>(lines: impl IntoIterator<Item = &'a str>) -> Chain {
    let lines: Vec<&str> = lines
        .into_iter()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let mut nodes = Vec::new();
    let mut edits = Vec::new();
    for line in lines {
        let Ok(entry) = serde_json::from_str::<FastLine>(line) else {
            continue;
        };
        let Some(id) = entry.id.as_ref().and_then(|raw| raw_string(raw)) else {
            continue;
        };
        let parent = entry.parent_id.as_ref().and_then(|raw| raw_string(raw));
        let kind = entry.kind.as_ref().and_then(|raw| raw_string(raw));
        if kind.as_deref() == Some("context_edit") {
            edits.push(Edit {
                id: id.clone(),
                target: entry.target_id.as_ref().and_then(|raw| raw_string(raw)),
                raw: line,
            });
        }
        let message = if kind.as_deref() == Some("message") {
            match entry.message {
                None => Message::Missing,
                Some(None) => Message::Null,
                Some(Some(raw)) => Message::Raw(raw.get()),
            }
        } else {
            Message::Missing
        };
        nodes.push(Node {
            id,
            parent,
            message,
        });
    }
    chain_json(&nodes, &edits)
}

struct Node<'a> {
    id: String,
    parent: Option<String>,
    message: Message<'a>,
}

enum Message<'a> {
    Missing,
    Null,
    Raw(&'a str),
}

struct Edit<'a> {
    id: String,
    target: Option<String>,
    raw: &'a str,
}

struct Piece<'a> {
    part: Part<'a>,
    entry_id: String,
    user: bool,
    counts_as_message: bool,
}

enum Part<'a> {
    Null,
    Borrowed(&'a str),
    Owned(String),
}

impl Part<'_> {
    fn write(&self, out: &mut String) {
        match self {
            Part::Null => out.push_str("null"),
            Part::Borrowed(text) => out.push_str(text),
            Part::Owned(text) => out.push_str(text),
        }
    }

    fn width(&self) -> usize {
        match self {
            Part::Null => 4,
            Part::Borrowed(text) => text.len(),
            Part::Owned(text) => text.len(),
        }
    }
}

/// Non-message rows stay in the parent walk and are not emitted. A `context_edit`
/// row follows its target message on the chain, so a page that holds the target
/// also holds the edit.
fn chain_json(nodes: &[Node], edits: &[Edit]) -> Chain {
    if nodes.is_empty() {
        return empty_chain();
    }
    let id_to_idx: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(index, node)| (node.id.as_str(), index))
        .collect();
    let Some(mut current) = nodes
        .iter()
        .enumerate()
        .rev()
        .find(|(_, node)| !matches!(node.message, Message::Missing))
        .map(|(index, _)| index)
    else {
        return empty_chain();
    };
    let mut order = Vec::new();
    let mut visited = HashSet::new();
    loop {
        if !visited.insert(current) {
            break;
        }
        order.push(current);
        match nodes[current].parent.as_deref() {
            None => break,
            Some(parent) => match id_to_idx.get(parent) {
                Some(&index) => current = index,
                None => break,
            },
        }
    }
    order.reverse();

    let mut edits_by_target: HashMap<&str, Vec<&Edit>> = HashMap::new();
    for edit in edits {
        if let Some(target) = edit.target.as_deref() {
            edits_by_target.entry(target).or_default().push(edit);
        }
    }
    let mut pieces = Vec::new();
    for index in order {
        match nodes[index].message {
            Message::Missing => {}
            Message::Null => pieces.push(Piece {
                part: Part::Null,
                entry_id: nodes[index].id.clone(),
                user: false,
                counts_as_message: false,
            }),
            Message::Raw(raw) => {
                let user = serde_json::from_str::<RoleOnly>(raw)
                    .ok()
                    .and_then(|row| row.role.map(|role| role == "user"))
                    .unwrap_or(false);
                if let Some(rewritten) = entry_id_json(raw, &nodes[index].id) {
                    pieces.push(Piece {
                        part: Part::Owned(rewritten),
                        entry_id: nodes[index].id.clone(),
                        user,
                        counts_as_message: true,
                    });
                    for edit in edits_by_target
                        .get(nodes[index].id.as_str())
                        .into_iter()
                        .flatten()
                    {
                        pieces.push(Piece {
                            part: Part::Borrowed(edit.raw),
                            entry_id: edit.id.clone(),
                            user: false,
                            counts_as_message: false,
                        });
                    }
                } else {
                    pieces.push(Piece {
                        part: Part::Borrowed(raw),
                        entry_id: nodes[index].id.clone(),
                        user,
                        counts_as_message: true,
                    });
                }
            }
        }
    }
    join_pieces(&pieces)
}

fn empty_chain() -> Chain {
    Chain {
        json: Arc::from("[]"),
        spans: Vec::new(),
        message_count: 0,
        user_count: 0,
        turn_count: 0,
        last_entry_id: String::new(),
    }
}

fn join_pieces(pieces: &[Piece]) -> Chain {
    let mut size = 2usize;
    for piece in pieces {
        size = size.saturating_add(piece.part.width().saturating_add(1));
    }
    let mut out = String::with_capacity(size);
    let mut spans = Vec::with_capacity(pieces.len());
    out.push('[');
    for (index, piece) in pieces.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        let start = u32::try_from(out.len()).unwrap_or(u32::MAX);
        piece.part.write(&mut out);
        let end = u32::try_from(out.len()).unwrap_or(u32::MAX);
        spans.push(ChainSpan {
            start,
            end,
            entry_id: piece.entry_id.clone(),
            user: piece.user,
            counts_as_message: piece.counts_as_message,
        });
    }
    out.push(']');
    let message_count = spans.iter().filter(|span| span.counts_as_message).count() as u32;
    let user_count = spans.iter().filter(|span| span.user).count() as u32;
    let turn_count = turn_bounds(&spans).len() as u32;
    let last_entry_id = spans
        .last()
        .map(|span| span.entry_id.clone())
        .unwrap_or_default();
    Chain {
        json: Arc::from(out),
        spans,
        message_count,
        user_count,
        turn_count,
        last_entry_id,
    }
}

const PAGE_MAX_TURNS: usize = 16;
const PAGE_MAX_MESSAGES: usize = 160;

fn turn_bounds(spans: &[ChainSpan]) -> Vec<(usize, usize)> {
    let mut turns = Vec::new();
    if spans.is_empty() {
        return turns;
    }
    let mut start = 0usize;
    for (index, span) in spans.iter().enumerate() {
        if span.user && index != start {
            turns.push((start, index));
            start = index;
        }
    }
    turns.push((start, spans.len()));
    turns
}

/// The batch ending just before `until`, matching the UI's tail window.
fn batch_start(turns: &[(usize, usize)], until: usize) -> usize {
    if until == 0 {
        return 0;
    }
    let mut start_turn = until - 1;
    let mut count = turns[start_turn].1 - turns[start_turn].0;
    let mut used = 1usize;
    while start_turn > 0 && used < PAGE_MAX_TURNS {
        let size = turns[start_turn - 1].1 - turns[start_turn - 1].0;
        if count + size > PAGE_MAX_MESSAGES {
            break;
        }
        start_turn -= 1;
        used += 1;
        count += size;
    }
    turns[start_turn].0
}

fn window_ending_at(spans: &[ChainSpan], until: usize) -> (usize, usize) {
    let until = until.min(spans.len());
    let turns = turn_bounds(spans);
    let mut end_turn = 0usize;
    for (index, turn) in turns.iter().enumerate() {
        if turn.0 >= until {
            break;
        }
        end_turn = index + 1;
    }
    if end_turn == 0 {
        return (0, 0);
    }
    (
        batch_start(&turns, end_turn),
        turns[end_turn - 1].1.min(until),
    )
}

fn window_containing(spans: &[ChainSpan], index: usize) -> (usize, usize) {
    let turns = turn_bounds(spans);
    let mut end_turn = turns.len();
    for (turn_index, turn) in turns.iter().enumerate() {
        if index >= turn.0 && index < turn.1 {
            end_turn = turn_index + 1;
            break;
        }
    }
    if end_turn == 0 {
        return (0, 0);
    }
    (batch_start(&turns, end_turn), turns[end_turn - 1].1)
}

fn page_of(chain: &Chain, window: MessageWindow<'_>) -> MessagePage {
    let spans = &chain.spans;
    let (start, end) = match window {
        MessageWindow::Tail => window_ending_at(spans, spans.len()),
        MessageWindow::BeforeEntry(id) => spans
            .iter()
            .position(|span| span.entry_id == id)
            .map(|index| window_ending_at(spans, index))
            .unwrap_or((0, 0)),
        MessageWindow::AroundEntry(id) => spans
            .iter()
            .position(|span| span.entry_id == id)
            .map(|index| window_containing(spans, index))
            .unwrap_or((0, 0)),
        MessageWindow::AroundQuery(query) => {
            let needle = query.to_lowercase();
            spans
                .iter()
                .position(|span| {
                    chain.json[span.start as usize..span.end as usize]
                        .to_lowercase()
                        .contains(&needle)
                })
                .map(|index| window_containing(spans, index))
                .unwrap_or((0, 0))
        }
    };
    let messages_json = slice_json(&chain.json, spans, start, end);
    let users_before = spans.iter().take(start).filter(|span| span.user).count() as u32;
    let turns_before = turn_bounds(spans)
        .iter()
        .take_while(|turn| turn.1 <= start)
        .count() as u32;
    MessagePage {
        messages_json,
        range_start: start,
        range_end: end,
        total_messages: spans.len(),
        total_users: chain.user_count,
        total_turns: chain.turn_count,
        users_before,
        turns_before,
        message_count: chain.message_count,
        last_entry_id: chain.last_entry_id.clone(),
    }
}

fn slice_json(json: &str, spans: &[ChainSpan], start: usize, end: usize) -> String {
    if start >= end || end > spans.len() {
        return "[]".to_owned();
    }
    let mut out = String::from("[");
    for (index, span) in spans[start..end].iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(&json[span.start as usize..span.end as usize]);
    }
    out.push(']');
    out
}

fn entry_id_json(message: &str, id: &str) -> Option<String> {
    let role = serde_json::from_str::<RoleOnly>(message).ok()?.role;
    if role != Some("user") && role != Some("assistant") {
        return None;
    }
    let trimmed = message.trim();
    let inner = trimmed.strip_prefix('{')?.strip_suffix('}')?;
    let id_json = serde_json::to_string(id).unwrap_or_else(|_| "\"\"".to_owned());
    let inner = inner.trim();
    Some(if inner.is_empty() {
        format!("{{\"entryId\":{id_json}}}")
    } else {
        format!("{{\"entryId\":{id_json},{inner}}}")
    })
}

fn raw_string(raw: &RawValue) -> Option<String> {
    serde_json::from_str(raw.get()).ok()
}

#[derive(Deserialize)]
struct FastLine<'a> {
    #[serde(rename = "type", default, borrow)]
    kind: Option<&'a RawValue>,
    #[serde(default, borrow)]
    id: Option<&'a RawValue>,
    #[serde(rename = "parentId", default, borrow)]
    parent_id: Option<&'a RawValue>,
    #[serde(default, borrow, deserialize_with = "double_option")]
    message: Option<Option<&'a RawValue>>,
    #[serde(rename = "targetId", default, borrow)]
    target_id: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct RoleOnly<'a> {
    #[serde(borrow)]
    role: Option<&'a str>,
}

fn double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Ok(Some(Option::<T>::deserialize(deserializer)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::collections::HashMap;
    use std::fs;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    const FIXTURE: &str = r#"
{"type":"session","id":"s","timestamp":"t","cwd":"/tmp"}
{"type":"message","id":"user-1","parentId":null,"message":{"role":"user","content":"hello"}}
{"type":"message","id":"assistant-1","parentId":"user-1","message":{"role":"assistant","content":"abandoned"}}
{"type":"message","id":"user-2","parentId":"user-1","message":{"role":"user","content":"fork"}}
{"type":"model_change","id":"m1","parentId":"user-2","model":"x"}
{"type":"message","id":"assistant-2","parentId":"m1","message":{"role":"assistant","content":[{"type":"text","text":"new"},{"type":"toolCall","id":"call-1","name":"bash","arguments":{"cmd":"echo hi"}}]}}
{"type":"message","id":"tool-2","parentId":"assistant-2","message":{"role":"toolResult","toolCallId":"call-1","content":[{"type":"text","text":"UNIQUE_TOOL_BODY } \"keep\""}],"isError":false}}
{"type":"message","id":"null-msg","parentId":"tool-2","message":null}
{"type":"context_edit","id":"edit-1","parentId":"null-msg","targetId":"user-2","replacement":null}
{"type":"context_edit","id":"edit-2","parentId":"edit-1","targetId":"assistant-1","replacement":null}
not json
{"type":"message","parentId":null,"message":{"role":"user","content":"no id"}}
"#;

    #[test]
    fn message_chain_matches_the_value_parser_and_keeps_tool_bodies() {
        let parsed: Vec<Value> =
            serde_json::from_str(&messages_json_from_lines(FIXTURE.lines())).unwrap();
        assert_eq!(parsed, legacy_messages(FIXTURE));
        assert_eq!(parsed.len(), 6);
        assert_eq!(parsed[0]["entryId"], "user-1");
        assert_eq!(parsed[0]["content"], "hello");
        assert_eq!(parsed[1]["entryId"], "user-2");
        assert_eq!(parsed[2]["targetId"], "user-2");
        assert_eq!(parsed[3]["entryId"], "assistant-2");
        assert_eq!(parsed[3]["content"][1]["name"], "bash");
        assert!(parsed[4].get("entryId").is_none());
        assert_eq!(parsed[4]["role"], "toolResult");
        assert!(parsed[4]["content"]
            .to_string()
            .contains("UNIQUE_TOOL_BODY"));
        assert!(parsed[5].is_null());
        assert!(parsed.iter().all(|entry| entry["content"] != "abandoned"));
    }

    #[test]
    fn a_parent_cycle_stays_finite_and_matches_the_value_parser() {
        let text = r#"
{"type":"message","id":"a","parentId":"b","message":{"role":"user","content":"a"}}
{"type":"message","id":"b","parentId":"a","message":{"role":"assistant","content":"b"}}
"#;
        let parsed: Vec<Value> =
            serde_json::from_str(&messages_json_from_lines(text.lines())).unwrap();
        assert_eq!(parsed, legacy_messages(text));
        assert!(parsed.len() <= 2);
    }

    #[test]
    fn cache_hit_reuses_the_chain_and_an_append_drops_it() {
        let (temp, data) = plane(&[(
            "session-a",
            r#"{"type":"message","id":"user-1","parentId":null,"message":{"role":"user","content":"hello"}}
{"type":"message","id":"tool-1","parentId":"user-1","message":{"role":"toolResult","toolCallId":"t","content":"UNIQUE_TOOL_BODY"}}"#,
        )]);
        let first = data
            .read_session_messages_json("workspace-a", "session-a")
            .unwrap();
        let second = data
            .read_session_messages_json("workspace-a", "session-a")
            .unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        assert_eq!(data.session_message_parses().unwrap(), 1);
        let values = data
            .read_session_messages("workspace-a", "session-a")
            .unwrap();
        assert_eq!(values[1]["content"], "UNIQUE_TOOL_BODY");
        assert!(values[1].get("entryId").is_none());
        assert_eq!(data.session_message_parses().unwrap(), 1);

        let path = temp
            .join("sessions")
            .join("project")
            .join("session-a.jsonl");
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(
            file,
            r#"{{"type":"message","id":"user-2","parentId":"tool-1","message":{{"role":"user","content":"more"}}}}"#
        )
        .unwrap();
        drop(file);
        let third = data
            .read_session_messages_json("workspace-a", "session-a")
            .unwrap();
        assert!(!Arc::ptr_eq(&first, &third));
        assert_eq!(data.session_message_parses().unwrap(), 2);
        let values = data
            .read_session_messages("workspace-a", "session-a")
            .unwrap();
        assert_eq!(values.last().unwrap()["content"], "more");
        assert_eq!(values.last().unwrap()["entryId"], "user-2");
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn the_cache_keeps_four_sessions_and_forgets_the_oldest() {
        let files: Vec<(String, String)> = (0..5)
            .map(|index| {
                (
                    format!("s{index}"),
                    format!(
                        r#"{{"type":"message","id":"u{index}","parentId":null,"message":{{"role":"user","content":"{index}"}}}}"#
                    ),
                )
            })
            .collect();
        let borrowed: Vec<(&str, &str)> = files
            .iter()
            .map(|(id, body)| (id.as_str(), body.as_str()))
            .collect();
        let (temp, data) = plane(&borrowed);
        let mut first = None;
        for index in 0..5 {
            let json = data
                .read_session_messages_json("workspace-a", &format!("s{index}"))
                .unwrap();
            if index == 0 {
                first = Some(json);
            }
        }
        assert_eq!(data.session_message_parses().unwrap(), 5);
        let newest = data
            .read_session_messages_json("workspace-a", "s4")
            .unwrap();
        assert_eq!(data.session_message_parses().unwrap(), 5);
        let again = data
            .read_session_messages_json("workspace-a", "s0")
            .unwrap();
        assert!(!Arc::ptr_eq(first.as_ref().unwrap(), &again));
        assert_eq!(&*again, &*first.unwrap());
        assert_eq!(data.session_message_parses().unwrap(), 6);
        let _ = newest;
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn the_byte_budget_drops_older_chains_and_forget_removes_one() {
        let mut cache = SessionMessageCache::with_limits(4, 30);
        let older = PathBuf::from("older");
        let newer = PathBuf::from("newer");
        let huge = PathBuf::from("huge");
        cache.insert(older.clone(), 1, 1, test_chain("123456789012345"));
        cache.insert(newer.clone(), 1, 1, test_chain("abcdefghijklmno"));
        cache.insert(PathBuf::from("third"), 1, 1, test_chain("123456789012345"));
        assert!(cache.get(&older, 1, 1).is_none());
        assert!(cache.get(&newer, 1, 1).is_some());
        cache.insert(
            huge.clone(),
            1,
            1,
            test_chain("123456789012345678901234567890123"),
        );
        assert!(cache.get(&huge, 1, 1).is_some());
        assert!(cache.get(&newer, 1, 1).is_none());
        cache.forget(&huge);
        assert!(cache.get(&huge, 1, 1).is_none());
    }

    fn test_chain(json: &str) -> Arc<Chain> {
        Arc::new(Chain {
            json: Arc::from(json),
            spans: Vec::new(),
            message_count: 0,
            user_count: 0,
            turn_count: 0,
            last_entry_id: String::new(),
        })
    }

    fn user_chain(count: usize) -> Chain {
        let mut lines = Vec::new();
        for index in 0..count {
            let parent = if index == 0 {
                "null".to_owned()
            } else {
                format!("\"u{}\"", index - 1)
            };
            lines.push(format!(
                r#"{{"type":"message","id":"u{index}","parentId":{parent},"message":{{"role":"user","content":"ask {index}"}}}}"#
            ));
        }
        chain_from_lines(lines.iter().map(String::as_str))
    }

    #[test]
    fn a_tail_page_is_the_newest_turns_and_a_short_chat_is_whole() {
        let short = user_chain(3);
        let page = page_of(&short, MessageWindow::Tail);
        assert_eq!(page.range_start, 0);
        assert_eq!(page.range_end, 3);
        assert_eq!(page.total_messages, 3);
        assert_eq!(page.message_count, 3);
        assert_eq!(page.last_entry_id, "u2");
        let values: Vec<Value> = serde_json::from_str(&page.messages_json).unwrap();
        assert_eq!(values.len(), 3);

        let long = user_chain(20);
        let tail = page_of(&long, MessageWindow::Tail);
        assert_eq!(tail.range_start, 4);
        assert_eq!(tail.range_end, 20);
        assert_eq!(tail.users_before, 4);
        assert_eq!(tail.total_users, 20);
        let earlier = page_of(&long, MessageWindow::BeforeEntry("u4"));
        assert_eq!(earlier.range_start, 0);
        assert_eq!(earlier.range_end, 4);
        let middle = user_chain(40);
        let previous = page_of(&middle, MessageWindow::BeforeEntry("u24"));
        assert_eq!(previous.range_end, 24);
        assert_eq!(previous.range_end - previous.range_start, 16);
        let first = page_of(&middle, MessageWindow::AroundEntry("u0"));
        assert_eq!(first.range_start, 0);
        assert!(first.range_end <= 16);
        let values: Vec<Value> = serde_json::from_str(&first.messages_json).unwrap();
        assert_eq!(values[0]["entryId"], "u0");
    }

    #[test]
    fn a_context_edit_stays_with_the_tail_and_not_the_earlier_batch() {
        let mut lines = Vec::new();
        for index in 0..20 {
            let parent = if index == 0 {
                "null".to_owned()
            } else {
                format!("\"u{}\"", index - 1)
            };
            lines.push(format!(
                r#"{{"type":"message","id":"u{index}","parentId":{parent},"message":{{"role":"user","content":"ask {index}"}}}}"#
            ));
        }
        lines.push(
            r#"{"type":"context_edit","id":"edit-1","parentId":"u19","targetId":"u19","replacement":null}"#
                .to_owned(),
        );
        let chain = chain_from_lines(lines.iter().map(String::as_str));
        let tail = page_of(&chain, MessageWindow::Tail);
        assert!(tail.messages_json.contains("edit-1"));
        let earlier = page_of(&chain, MessageWindow::BeforeEntry("u4"));
        assert!(!earlier.messages_json.contains("edit-1"));
        assert_eq!(tail.message_count, 20);
    }

    #[test]
    fn a_context_edit_on_an_early_message_stays_with_that_batch() {
        let mut lines = Vec::new();
        for index in 0..20 {
            let parent = if index == 0 {
                "null".to_owned()
            } else {
                format!("\"u{}\"", index - 1)
            };
            lines.push(format!(
                r#"{{"type":"message","id":"u{index}","parentId":{parent},"message":{{"role":"user","content":"ask {index}"}}}}"#
            ));
        }
        lines.push(
            r#"{"type":"context_edit","id":"edit-1","parentId":"u19","targetId":"u1","replacement":null}"#
                .to_owned(),
        );
        let chain = chain_from_lines(lines.iter().map(String::as_str));
        let tail = page_of(&chain, MessageWindow::Tail);
        assert!(!tail.messages_json.contains("edit-1"));
        let earlier = page_of(&chain, MessageWindow::BeforeEntry("u4"));
        assert!(earlier.messages_json.contains("edit-1"));
        let values: Vec<Value> = serde_json::from_str(&earlier.messages_json).unwrap();
        let target = values
            .iter()
            .position(|value| value["entryId"] == "u1")
            .unwrap();
        assert_eq!(values[target + 1]["id"], "edit-1");
    }

    #[test]
    #[ignore]
    fn time_large_session_message_cache() {
        let Ok(path) = std::env::var("SPOPI_SESSION_PERF") else {
            return;
        };
        let path = PathBuf::from(path);
        let file = fs::File::open(&path).unwrap();
        let mut cwd = None;
        let mut id = None;
        for line in std::io::BufRead::lines(std::io::BufReader::new(file)) {
            let line = line.unwrap();
            if line.trim().is_empty() {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if value.get("type").and_then(Value::as_str) == Some("session") {
                cwd = value.get("cwd").and_then(Value::as_str).map(PathBuf::from);
                id = value.get("id").and_then(Value::as_str).map(str::to_owned);
                break;
            }
        }
        let Some(cwd) = cwd else { return };
        let Some(id) = id else { return };
        let Ok(data) = HostDataPlane::new(HashMap::from([("perf".into(), cwd)])) else {
            return;
        };
        let Some(root) = path.parent() else { return };
        let data = data.with_session_root(root.to_path_buf());
        let started = std::time::Instant::now();
        let parsed = messages_chain_from_path(&path).unwrap();
        let parse_ms = started.elapsed().as_millis();
        let started = std::time::Instant::now();
        let cold = data.read_session_messages_json("perf", &id).unwrap();
        let cold_ms = started.elapsed().as_millis();
        let started = std::time::Instant::now();
        let hot = data.read_session_messages_json("perf", &id).unwrap();
        let hot_ms = started.elapsed().as_millis();
        assert!(Arc::ptr_eq(&cold, &hot));
        assert_eq!(parsed.json.len(), cold.len());
        let started = std::time::Instant::now();
        let mut frame = String::with_capacity(cold.len() + 80);
        frame.push_str("{\"messages\":");
        frame.push_str(&cold);
        frame.push_str(",\"operation\":\"read_session_messages\",\"requestId\":\"r\",\"type\":\"data_response\"}");
        let frame_ms = started.elapsed().as_millis();
        assert!(frame.len() > cold.len());
        println!(
            "parse_ms={parse_ms} cold_ms={cold_ms} hot_ms={hot_ms} frame_ms={frame_ms} bytes={}",
            cold.len()
        );
    }

    fn plane(files: &[(&str, &str)]) -> (PathBuf, HostDataPlane) {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("spopi-msg-cache-{nonce}"));
        let workspace = temp.join("workspace");
        let sessions = temp.join("sessions").join("project");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&sessions).unwrap();
        let cwd = serde_json::to_string(&workspace.to_string_lossy()).unwrap();
        for (id, body) in files {
            let header = format!(
                "{{\"type\":\"session\",\"id\":{id_json},\"timestamp\":\"2026-01-01\",\"cwd\":{cwd}}}\n",
                id_json = serde_json::to_string(id).unwrap()
            );
            fs::write(
                sessions.join(format!("{id}.jsonl")),
                format!("{header}{body}\n"),
            )
            .unwrap();
        }
        let data = HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace)]))
            .unwrap()
            .with_session_root(temp.join("sessions"));
        (temp, data)
    }

    fn legacy_messages(text: &str) -> Vec<Value> {
        let mut all_entries = Vec::new();
        let mut context_edits = Vec::new();
        for line in text.lines() {
            if line.trim().is_empty() {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let Some(id) = entry.get("id").and_then(Value::as_str).map(str::to_owned) else {
                continue;
            };
            let parent_id = entry
                .get("parentId")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let message_value = if entry.get("type").and_then(Value::as_str) == Some("message") {
                entry
                    .get("message")
                    .cloned()
                    .map(|message| super::super::message_with_entry_id(message, &id))
            } else {
                None
            };
            if entry.get("type").and_then(Value::as_str) == Some("context_edit") {
                context_edits.push(entry);
            }
            all_entries.push((id, parent_id, message_value));
        }
        if all_entries.is_empty() {
            return Vec::new();
        }
        let id_to_idx: HashMap<&str, usize> = all_entries
            .iter()
            .enumerate()
            .map(|(index, (id, _, _))| (id.as_str(), index))
            .collect();
        let Some(mut current) = all_entries
            .iter()
            .enumerate()
            .rev()
            .find(|(_, (_, _, message))| message.is_some())
            .map(|(index, _)| index)
        else {
            return Vec::new();
        };
        let mut chain = Vec::new();
        let mut visited = HashSet::new();
        loop {
            if !visited.insert(current) {
                break;
            }
            if let Some(message) = &all_entries[current].2 {
                chain.push(message.clone());
            }
            match all_entries[current].1.as_deref() {
                None => break,
                Some(parent) => match id_to_idx.get(parent) {
                    Some(&index) => current = index,
                    None => break,
                },
            }
        }
        chain.reverse();
        let mut out = Vec::new();
        for message in chain {
            let id = message
                .get("entryId")
                .and_then(Value::as_str)
                .map(str::to_owned);
            out.push(message);
            let Some(id) = id else {
                continue;
            };
            for edit in &context_edits {
                if edit.get("targetId").and_then(Value::as_str) == Some(id.as_str()) {
                    out.push(edit.clone());
                }
            }
        }
        out
    }
}
