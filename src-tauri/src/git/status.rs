// ABOUTME: Reads git status and serves a path diff from a fresh status.
// ABOUTME: Commits, history, and the WebSocket dispatcher live in sibling modules.

use super::*;

impl GitService {
    pub fn new() -> Self {
        Self {
            write_slots: Arc::new(Mutex::new(HashMap::new())),
        }
    }
    pub fn status(&self, root: &Path) -> Result<GitStatusSnapshot, String> {
        assert_workspace_root(root)?;
        let output = git(
            root,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
            ],
        )?;
        let parsed = parse_porcelain_v2_z(&output);
        let head_oid = git_line(root, &["rev-parse", "--verify", "HEAD"]);
        let index_tree_oid = git_line(root, &["write-tree"]);
        let stats = change_stats(root, &parsed.head_state, parsed.counts.untracked);
        let remotes = remote::remote_names(root).unwrap_or_default();
        Ok(GitStatusSnapshot {
            head_state: parsed.head_state,
            head_oid,
            index_tree_oid,
            branch: parsed.branch,
            upstream: parsed.upstream,
            remotes,
            ahead: parsed.ahead,
            behind: parsed.behind,
            change_stats: stats,
            counts: parsed.counts,
            returned_entry_count: parsed.entries.len(),
            total_entry_count: parsed.total_entry_count,
            truncated: parsed.truncated,
            entries: parsed.entries,
        })
    }
    pub(crate) fn belongs_to_group(&self, entry: &GitStatusEntry, group: &str) -> bool {
        match group {
            "conflicted" => entry.entry_kind == "unmerged",
            "untracked" => entry.entry_kind == "untracked",
            "staged" => entry
                .xy
                .as_deref()
                .is_some_and(|xy| xy.as_bytes().first().is_some_and(|value| *value != b'.')),
            "changes" => entry
                .xy
                .as_deref()
                .is_some_and(|xy| xy.as_bytes().get(1).is_some_and(|value| *value != b'.')),
            _ => false,
        }
    }

    pub fn diff(
        &self,
        root: &Path,
        group: &str,
        path_bytes: &[u8],
    ) -> Result<GitDiffResponse, String> {
        assert_workspace_root(root)?;
        if !matches!(group, "staged" | "changes" | "untracked" | "head") {
            return Err("unsupported diff group".into());
        }
        if path_bytes.starts_with(b":(") {
            return Err("stale path".into());
        }
        let entry = status_entries(root)?
            .into_iter()
            .find(|item| entry_has_path(item, path_bytes))
            .ok_or("stale path")?;
        // `head` is every uncommitted change of the file, whichever group it is in.
        if group != "head" && !self.belongs_to_group(&entry, group) {
            return Err("stale path".into());
        }
        let path = path_arg(path_bytes);
        let args = match group {
            "staged" => Ok(vec![
                "--literal-pathspecs".into(),
                "diff".into(),
                "--cached".into(),
                "--".into(),
                path,
            ]),
            "changes" => Ok(vec![
                "--literal-pathspecs".into(),
                "diff".into(),
                "--".into(),
                path,
            ]),
            "untracked" => Ok(vec![
                "--literal-pathspecs".into(),
                "diff".into(),
                "--no-index".into(),
                "/dev/null".into(),
                path,
            ]),
            "head" => head_diff_args(root, &entry, path),
            _ => Err("unsupported diff group".into()),
        }?;
        let mut patch = git_os(root, &args)?;
        let truncated = patch.len() > MAX_DIFF_BYTES;
        patch.truncate(MAX_DIFF_BYTES);
        // Detect non-textual diff cases that must render as raw patch with an
        // explicit reason rather than a side-by-side alignment.
        let patch_str = String::from_utf8_lossy(&patch);
        let is_binary_marker = patch_str.contains("Binary files ")
            || patch_str.contains("GIT binary patch")
            || patch_str.contains("Binary files a/")
            || patch.contains(&0);
        let fallback_reason = if entry.submodule.is_some() {
            Some("submodule".to_string())
        } else if entry.entry_kind == "unmerged" {
            Some("conflict".to_string())
        } else if is_binary_marker {
            Some("binary".to_string())
        } else if entry.entry_kind == "rename" || entry.entry_kind == "copy" {
            // Rename/copy diffs are textual but may include a mode-only or
            // similarity block that cannot be aligned; fall back to raw patch.
            Some(entry.entry_kind.clone())
        } else {
            None
        };
        Ok(GitDiffResponse {
            path_bytes_base64: BASE64.encode(path_bytes),
            raw_patch: String::from_utf8_lossy(&patch).to_string(),
            truncated,
            fallback_reason,
        })
    }
}

/// Working tree against HEAD, or the untracked whole-file comparison.
/// A repository with no commits is compared to the empty tree.
fn head_diff_args(
    root: &Path,
    entry: &GitStatusEntry,
    path: OsString,
) -> Result<Vec<OsString>, String> {
    if entry.entry_kind == "untracked" {
        return Ok(vec![
            "--literal-pathspecs".into(),
            "diff".into(),
            "--no-index".into(),
            "/dev/null".into(),
            path,
        ]);
    }
    let base = match git_line(root, &["rev-parse", "--verify", "HEAD"]) {
        Some(oid) => oid,
        None => empty_tree_oid(root)?,
    };
    let mut args = vec![
        "--literal-pathspecs".into(),
        "diff".into(),
        OsString::from(base),
        "--".into(),
    ];
    if let Some(original) = entry_original_bytes(entry) {
        args.push(path_arg(&original));
    }
    args.push(path);
    Ok(args)
}

/// `hash-object` of an empty stdin. SHA-1 and SHA-256 repositories differ.
fn empty_tree_oid(root: &Path) -> Result<String, String> {
    let bytes = git(root, &["hash-object", "-t", "tree", "--stdin"])?;
    let oid = String::from_utf8_lossy(&bytes).trim().to_string();
    if oid.is_empty() {
        return Err("empty tree".into());
    }
    Ok(oid)
}
