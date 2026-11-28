// ABOUTME: Tests git parsing and the service against temporary repositories.
// ABOUTME: The tests create their own git history.
// ABOUTME: Unit tests moved out of the facade.
use super::*;
use std::process::Command;
#[test]
fn parses_paths_and_renames() {
    let p = parse_porcelain_v2_z(
            b"# branch.oid abc\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\x002 R. N... 100644 100644 100644 a a R100 new\0old\0? - weird\npath\0",
        );
    assert_eq!(p.entries.len(), 2);
    assert_eq!(p.entries[0].original_display_path.as_deref(), Some("old"));
    assert_eq!(p.head_state, "attached");
    assert_eq!(p.branch.as_deref(), Some("main"));
    assert_eq!(p.upstream.as_deref(), Some("origin/main"));
    assert_eq!(p.ahead, Some(2));
    assert_eq!(p.behind, Some(1));
}
#[test]
fn parses_unborn_branch() {
    let p = parse_porcelain_v2_z(b"# branch.oid (initial)\0# branch.head main\0");
    assert_eq!(p.head_state, "unborn");
    assert_eq!(p.branch.as_deref(), Some("main"));
}

#[test]
fn parses_a_path_with_spaces_and_a_staged_rename() {
    let spaced = parse_porcelain_v2_z(b"1 .M N... 100644 100644 100644 a a docs/my notes.md\0");
    assert_eq!(spaced.entries[0].display_path, "docs/my notes.md");
    assert_eq!(
        BASE64.decode(&spaced.entries[0].path_bytes_base64).unwrap(),
        b"docs/my notes.md"
    );
    assert_eq!(spaced.counts.staged, 0);
    assert_eq!(spaced.counts.changes, 1);

    let rename =
        parse_porcelain_v2_z(b"2 R. N... 100644 100644 100644 a a R100 new name.md\0old name.md\0");
    assert_eq!(rename.entries.len(), 1);
    assert_eq!(rename.entries[0].display_path, "new name.md");
    assert_eq!(
        rename.entries[0].original_display_path.as_deref(),
        Some("old name.md")
    );
    assert_eq!(
        BASE64
            .decode(
                rename.entries[0]
                    .original_path_bytes_base64
                    .as_deref()
                    .unwrap()
            )
            .unwrap(),
        b"old name.md"
    );
    assert_eq!(rename.counts.staged, 1);
    assert_eq!(rename.counts.changes, 0);
}

#[test]
fn init_repository_creates_main_and_is_idempotent() {
    let root = tempfile::tempdir().unwrap();
    let service = GitService::new();
    service.init_repository(root.path()).unwrap();
    let head = git(root.path(), &["symbolic-ref", "--short", "HEAD"]).unwrap();
    assert_eq!(String::from_utf8_lossy(&head).trim(), "main");
    service.init_repository(root.path()).unwrap();
    assert!(root.path().join(".git").is_dir());
}

/// Host Git (GitHub's Windows runners, a machine-wide `* text=auto`) can
/// rewrite LF to CRLF on checkout. These tests assert the blob they wrote,
/// so turn that conversion off in this repository only.
fn pin_literal_checkout(root: &Path) {
    let info = root.join(".git").join("info");
    let _ = std::fs::create_dir_all(&info);
    std::fs::write(info.join("attributes"), "* -text\n").unwrap();
    let _ = Command::new("git")
        .current_dir(root)
        .args(["config", "core.autocrlf", "false"])
        .output();
    let _ = Command::new("git")
        .current_dir(root)
        .args(["config", "core.eol", "lf"])
        .output();
}

fn init_repo_with_commit(root: &Path) {
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root)
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    pin_literal_checkout(root);
    std::fs::write(root.join("file.txt"), "base\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    assert!(run(&["commit", "-m", "base"]).status.success());
}

fn identity_for(entry: &GitStatusEntry, group: &str) -> GitPathIdentity {
    GitPathIdentity {
        group: group.to_owned(),
        path_bytes: BASE64.decode(&entry.path_bytes_base64).unwrap(),
        original_path_bytes: entry
            .original_path_bytes_base64
            .as_deref()
            .and_then(|value| BASE64.decode(value).ok()),
        xy: entry.xy.clone(),
        entry_kind: entry.entry_kind.clone(),
        submodule: entry.submodule.clone(),
    }
}

fn finish_commit(
    service: &GitService,
    root: &Path,
    message: &str,
    head: Option<String>,
    tree: Option<String>,
    amend: bool,
) -> String {
    let (tx, rx) = std::sync::mpsc::channel();
    service.commit_detached(
        root.to_path_buf(),
        "req".into(),
        message.to_owned(),
        amend,
        head,
        tree,
        Some(Box::new(move |frame| {
            let _ = tx.send(frame);
        })),
    );
    rx.recv_timeout(Duration::from_secs(10)).unwrap()
}

#[test]
fn push_publishes_to_a_bare_remote_and_then_reuses_the_upstream() {
    let remote = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .args(["init", "--bare"])
        .arg(remote.path())
        .output()
        .unwrap()
        .status
        .success());
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["remote", "add", "origin"])
        .arg(remote.path())
        .output()
        .unwrap()
        .status
        .success());

    let service = GitService::new();
    let first = service.push(root.path()).unwrap();
    assert_eq!(first.remote, "origin");
    assert!(first.set_upstream, "first push must publish the branch");
    // The branch now exists on the remote, so the upstream is real.
    let refs = Command::new("git")
        .current_dir(remote.path())
        .args(["for-each-ref", "--format=%(refname)"])
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&refs.stdout).contains(&format!("refs/heads/{}", first.branch)));

    std::fs::write(root.path().join("file.txt"), "second\n").unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["commit", "-am", "second"])
        .output()
        .unwrap()
        .status
        .success());
    let second = service.push(root.path()).unwrap();
    assert!(
        !second.set_upstream,
        "a configured upstream must be reused, not re-set"
    );
}

#[test]
fn push_refuses_a_detached_head() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["checkout", "--detach"])
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(
        service_push_error(root.path()),
        super::PUSH_DETACHED_HEAD,
        "a detached HEAD has no branch to publish"
    );
}

#[test]
fn push_reports_a_repository_without_a_remote() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    assert_eq!(service_push_error(root.path()), super::PUSH_NO_REMOTE);
}

#[test]
fn remote_urls_and_names_refuse_what_git_would_misread() {
    use super::remote::{is_safe_remote_name, is_safe_remote_url};
    for url in [
        "https://github.com/you/repo.git",
        "http://host/x",
        "ssh://git@github.com/you/repo.git",
        "git@github.com:you/repo.git",
        "file:///srv/repo.git",
    ] {
        assert!(is_safe_remote_url(url), "{url}");
    }
    for url in [
        "",
        "-uhack",
        "ext::sh -c touch% /tmp/x",
        "fd::17",
        "https://",
        "https://host/a b",
        "C:\\repos\\x.git",
        "/srv/repo.git",
        "git@host://evil",
        "github.com:you/repo.git",
    ] {
        assert!(!is_safe_remote_url(url), "{url}");
    }
    assert!(is_safe_remote_name("origin"));
    assert!(is_safe_remote_name("up-stream_2"));
    for name in ["", "-x", ".x", "a..b", "a/b", "a b", "x.lock"] {
        assert!(!is_safe_remote_name(name), "{name}");
    }
}

#[test]
fn remotes_can_be_added_changed_and_removed() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let service = GitService::new();
    assert!(service.remotes(root.path()).unwrap().is_empty());
    service
        .add_remote(root.path(), "origin", " https://example.com/a.git ")
        .unwrap();
    assert!(service
        .add_remote(root.path(), "origin", "https://example.com/b.git")
        .is_err());
    assert!(service
        .add_remote(root.path(), "other", "ext::sh -c id")
        .is_err());
    service
        .set_remote_url(root.path(), "origin", "git@example.com:me/a.git")
        .unwrap();
    let listed = service.remotes(root.path()).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, "origin");
    assert_eq!(listed[0].url, "git@example.com:me/a.git");
    let snapshot = service.status(root.path()).unwrap();
    assert_eq!(snapshot.remotes, vec!["origin".to_string()]);
    assert!(service
        .set_remote_url(root.path(), "missing", "https://example.com/a.git")
        .is_err());
    service.remove_remote(root.path(), "origin").unwrap();
    assert!(service.remotes(root.path()).unwrap().is_empty());
    assert!(service.remove_remote(root.path(), "origin").is_err());
}

#[test]
fn pull_without_an_upstream_reports_a_code() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let bare = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .args(["init", "--bare"])
        .arg(bare.path())
        .output()
        .unwrap()
        .status
        .success());
    let service = GitService::new();
    let url = format!(
        "file:///{}",
        bare.path()
            .display()
            .to_string()
            .replace('\\', "/")
            .trim_start_matches('/')
    );
    service.add_remote(root.path(), "origin", &url).unwrap();
    assert_eq!(
        service.pull(root.path()).unwrap_err(),
        super::remote::PULL_NO_UPSTREAM
    );
    let published = service.push(root.path()).unwrap();
    assert!(published.set_upstream);
    assert!(service.status(root.path()).unwrap().upstream.is_some());
}

fn service_push_error(root: &Path) -> String {
    GitService::new()
        .push(root)
        .expect_err("push must fail")
        .to_string()
}

#[test]
fn bounded_push_output_keeps_the_tail_where_git_puts_the_reason() {
    let short = super::bounded_push_output(b"  ! [rejected] main -> main  ");
    assert_eq!(short, "! [rejected] main -> main");
    let long = format!("{}REASON", "x".repeat(super::MAX_PUSH_OUTPUT_BYTES));
    let bounded = super::bounded_push_output(long.as_bytes());
    assert!(bounded.starts_with("..."));
    assert!(bounded.ends_with("REASON"));
    assert!(bounded.len() <= super::MAX_PUSH_OUTPUT_BYTES + 3);
}

#[test]
fn missing_git_spawn_is_a_stable_unavailable_error() {
    let mapped = super::map_git_spawn_error(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        "program not found",
    ));
    assert_eq!(mapped, super::GIT_NOT_FOUND);
    assert!(super::is_git_unavailable(&mapped));
    assert!(super::is_git_unavailable("program not found"));
    assert!(!super::is_git_unavailable("not a git repository"));
}

#[test]
fn parses_unmerged_stage_modes_and_object_ids() {
    let p = parse_porcelain_v2_z(
            b"u UU N... 100644 100755 100644 100644 deadbeef1111 deadbeef2222 deadbeef3333 conflict.txt\0",
        );
    let entry = &p.entries[0];
    assert_eq!(
        entry.unmerged_modes.as_deref(),
        Some(&["100644".into(), "100755".into(), "100644".into()][..])
    );
    assert_eq!(
        entry.unmerged_object_ids.as_deref(),
        Some(
            &[
                "deadbeef1111".into(),
                "deadbeef2222".into(),
                "deadbeef3333".into()
            ][..]
        )
    );
}
#[test]
fn stages_resolved_conflict_from_conflicted_snapshot() {
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    assert!(run(&["config", "user.name", "Test"]).status.success());
    assert!(run(&["config", "user.email", "test@example.com"])
        .status
        .success());
    std::fs::write(root.path().join("file.txt"), "base\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    assert!(run(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "base",
    ])
    .status
    .success());
    assert!(run(&["checkout", "-b", "feature"]).status.success());
    std::fs::write(root.path().join("file.txt"), "feature\n").unwrap();
    assert!(run(&["commit", "-am", "feature"]).status.success());
    assert!(run(&["checkout", "-"]).status.success());
    std::fs::write(root.path().join("file.txt"), "main\n").unwrap();
    assert!(run(&["commit", "-am", "main"]).status.success());
    assert!(!run(&["merge", "feature"]).status.success());

    let service = GitService::new();
    let snapshot = service.status(root.path()).unwrap();
    let entry = snapshot
        .entries
        .iter()
        .find(|entry| entry.entry_kind == "unmerged")
        .unwrap();
    // Resolve the file in the editor after the row was drawn conflicted.
    // Stage must accept that transition.
    std::fs::write(root.path().join("file.txt"), "resolved\n").unwrap();
    service
        .write(root.path(), &[identity_for(entry, "conflicted")], "stage")
        .unwrap();
    let after = service.status(root.path()).unwrap();
    assert_eq!(after.counts.conflicted, 0);
    assert_eq!(after.counts.staged, 1);
}

#[test]
fn nested_workspace_is_rejected_for_subdirectory_root() {
    // The host-derived workspace root is `parent/sub`, but a git subprocess
    // whose cwd is `sub` would discover the parent repository. Git Panel
    // must refuse to operate so the user never stages or commits files
    // from a repository scope they did not authorize.
    let parent = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(parent.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    std::fs::write(parent.path().join("parent.txt"), "p\n").unwrap();
    let sub = parent.path().join("sub");
    std::fs::create_dir_all(&sub).unwrap();
    std::fs::write(sub.join("sub.txt"), "s\n").unwrap();
    // Stage files in the parent repo from the parent root so a naive
    // `git commit` from `sub` would sweep them in.
    assert!(run(&["add", "parent.txt"]).status.success());
    assert!(run(&["add", "sub/sub.txt"]).status.success());

    let service = GitService::new();
    let err = service
        .status(&sub)
        .expect_err("nested workspace status must be refused");
    assert!(
        err.contains("nested") || err.contains("not a git repository"),
        "expected nested-repository rejection, got: {err}"
    );
    let err = service
        .prepare_ai_snapshot(&sub)
        .expect_err("nested workspace AI snapshot must be refused");
    assert!(
        err.contains("nested") || err.contains("not a git repository"),
        "expected nested-repository rejection, got: {err}"
    );
    let err = service
        .prepare_commit(&sub, "m", None, None, false)
        .expect_err("nested workspace commit must be refused");
    assert!(
        err.contains("nested") || err.contains("not a git repository"),
        "expected nested-repository rejection, got: {err}"
    );
}

#[test]
fn real_repo_stage_stale_and_discard_preserves_staged() {
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    pin_literal_checkout(root.path());
    std::fs::write(root.path().join("file.txt"), "one\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    assert!(run(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "initial"
    ])
    .status
    .success());
    std::fs::write(root.path().join("file.txt"), "two\n").unwrap();
    let service = GitService::new();
    let before_stage = service.status(root.path()).unwrap();
    let entry = before_stage
        .entries
        .iter()
        .find(|entry| entry.display_path == "file.txt")
        .unwrap();
    let seen = identity_for(entry, "changes");
    assert_eq!(seen.xy.as_deref(), Some(".M"));
    service
        .write(root.path(), std::slice::from_ref(&seen), "stage")
        .unwrap();
    std::fs::write(root.path().join("file.txt"), "three\n").unwrap();
    let stale = service.write(root.path(), &[seen], "stage").unwrap_err();
    assert_eq!(stale, "stale path");
    let after_stage = service.status(root.path()).unwrap();
    let staged = after_stage
        .entries
        .iter()
        .find(|entry| entry.display_path == "file.txt")
        .unwrap();
    assert!(service.belongs_to_group(staged, "staged"));
    assert_ne!(staged.xy.as_deref(), Some(".M"));
    service
        .write(root.path(), &[identity_for(staged, "changes")], "discard")
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(root.path().join("file.txt")).unwrap(),
        "two\n"
    );
}
#[test]
fn bounds_ai_diff_by_chars_files_and_lines() {
    let one_file = "diff --git a/a b/a\n".repeat(81);
    let (lines, lines_truncated) = bounded_ai_diff(one_file.as_bytes());
    assert!(lines_truncated);
    assert!(lines.lines().count() <= 80);

    let many_files = (0..81)
        .map(|index| format!("diff --git a/{index} b/{index}\n"))
        .collect::<String>();
    let (_, files_truncated) = bounded_ai_diff(many_files.as_bytes());
    assert!(files_truncated);

    let oversized = "x".repeat(24_001);
    let (chars, chars_truncated) = bounded_ai_diff(oversized.as_bytes());
    assert!(chars_truncated);
    assert!(chars.chars().count() <= 24_000);
}
#[test]
fn partial_stage_commit_requires_confirm_partial() {
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    std::fs::write(root.path().join("file.txt"), "one\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    assert!(run(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "initial"
    ])
    .status
    .success());
    std::fs::write(root.path().join("file.txt"), "two\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    std::fs::write(root.path().join("file.txt"), "three\n").unwrap();
    let service = GitService::new();
    let snapshot = service.prepare_ai_snapshot(root.path()).unwrap();
    let error = service
        .prepare_commit(
            root.path(),
            "test: partial",
            snapshot.head_oid.as_deref(),
            snapshot.index_tree_oid.as_deref(),
            false,
        )
        .unwrap_err();
    assert_eq!(error, "confirmation required");
    service
        .prepare_commit(
            root.path(),
            "test: partial",
            snapshot.head_oid.as_deref(),
            snapshot.index_tree_oid.as_deref(),
            true,
        )
        .unwrap();
    let frame = finish_commit(
        &service,
        root.path(),
        "test: partial",
        snapshot.head_oid.clone(),
        snapshot.index_tree_oid.clone(),
        false,
    );
    assert!(
        frame.contains("\"status\":\"succeeded\""),
        "frame was: {frame}"
    );
}
#[test]
fn binary_diff_detected_as_fallback_reason() {
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    // Write a file with NUL bytes so Git treats it as binary.
    let binary_content = vec![b'G', b'I', b'F', 0u8, 1u8, 2u8, 3u8];
    std::fs::write(root.path().join("blob.bin"), &binary_content).unwrap();
    assert!(run(&["add", "blob.bin"]).status.success());
    assert!(run(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "initial"
    ])
    .status
    .success());
    let modified = vec![b'G', b'I', b'F', 0u8, 9u8, 9u8, 9u8];
    std::fs::write(root.path().join("blob.bin"), &modified).unwrap();
    let service = GitService::new();
    let snapshot = service.status(root.path()).unwrap();
    let entry = snapshot
        .entries
        .iter()
        .find(|e| e.display_path == "blob.bin")
        .unwrap();
    let path_bytes = BASE64.decode(&entry.path_bytes_base64).unwrap();
    let diff = service.diff(root.path(), "changes", &path_bytes).unwrap();
    assert_eq!(diff.fallback_reason.as_deref(), Some("binary"));
}
#[test]
fn rejects_magic_paths() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    std::fs::write(root.path().join("file.txt"), "changed\n").unwrap();
    let service = GitService::new();
    let err = service
        .write(
            root.path(),
            &[GitPathIdentity {
                group: "changes".into(),
                path_bytes: b":(glob)*".to_vec(),
                original_path_bytes: None,
                xy: Some(".M".into()),
                entry_kind: "ordinary".into(),
                submodule: None,
            }],
            "stage",
        )
        .unwrap_err();
    assert_eq!(err, "stale path");
    let status = service.status(root.path()).unwrap();
    let entry = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "file.txt")
        .unwrap();
    assert_eq!(entry.xy.as_deref(), Some(".M"));
}
#[test]
fn write_refuses_a_path_missing_from_status() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let service = GitService::new();
    let err = service
        .write(
            root.path(),
            &[GitPathIdentity {
                group: "changes".into(),
                path_bytes: b"missing.txt".to_vec(),
                original_path_bytes: None,
                xy: Some(".M".into()),
                entry_kind: "ordinary".into(),
                submodule: None,
            }],
            "stage",
        )
        .unwrap_err();
    assert_eq!(err, "stale path");
    assert!(!root.path().join("missing.txt").exists());
}
#[test]
fn rejects_empty_write_batches() {
    let service = GitService::new();
    let root = tempfile::tempdir().unwrap();
    assert_eq!(
        service.write(root.path(), &[], "stage").unwrap_err(),
        "invalid path batch"
    );
}
#[test]
fn discard_refuses_when_the_path_left_its_group() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    std::fs::write(root.path().join("file.txt"), "changed\n").unwrap();
    let service = GitService::new();
    let before = service.status(root.path()).unwrap();
    let entry = before
        .entries
        .iter()
        .find(|entry| entry.display_path == "file.txt")
        .unwrap();
    let seen = identity_for(entry, "changes");
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["add", "file.txt"])
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(
        service.write(root.path(), &[seen], "discard").unwrap_err(),
        "stale path"
    );
    assert_eq!(
        std::fs::read_to_string(root.path().join("file.txt")).unwrap(),
        "changed\n"
    );
}
#[test]
fn prepare_commit_refuses_a_changed_index_or_a_moved_head() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    std::fs::write(root.path().join("file.txt"), "staged\n").unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["add", "file.txt"])
        .output()
        .unwrap()
        .status
        .success());
    let service = GitService::new();
    let snapshot = service.prepare_ai_snapshot(root.path()).unwrap();
    std::fs::write(root.path().join("other.txt"), "x\n").unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["add", "other.txt"])
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(
        service
            .prepare_commit(
                root.path(),
                "test",
                snapshot.head_oid.as_deref(),
                snapshot.index_tree_oid.as_deref(),
                false,
            )
            .unwrap_err(),
        "staged changed"
    );

    let moved = tempfile::tempdir().unwrap();
    init_repo_with_commit(moved.path());
    std::fs::write(moved.path().join("file.txt"), "staged\n").unwrap();
    assert!(Command::new("git")
        .current_dir(moved.path())
        .args(["add", "file.txt"])
        .output()
        .unwrap()
        .status
        .success());
    let before = service.prepare_ai_snapshot(moved.path()).unwrap();
    assert!(Command::new("git")
        .current_dir(moved.path())
        .args(["commit", "-m", "moves head"])
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(
        service
            .prepare_commit(
                moved.path(),
                "test",
                before.head_oid.as_deref(),
                before.index_tree_oid.as_deref(),
                false,
            )
            .unwrap_err(),
        "staged changed"
    );
}

#[test]
fn detached_commit_captures_snapshot_before_waiting_for_write_slot() {
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    run(&["config", "user.name", "Test"]);
    run(&["config", "user.email", "test@example.com"]);
    run(&["config", "core.hooksPath", ".git/hooks"]);
    std::fs::write(root.path().join("file.txt"), "one\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    assert!(run(&["commit", "-m", "initial"]).status.success());
    std::fs::write(root.path().join("file.txt"), "two\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    let service = GitService::new();
    let snapshot = service.prepare_ai_snapshot(root.path()).unwrap();
    service
        .prepare_commit(
            root.path(),
            "test",
            snapshot.head_oid.as_deref(),
            snapshot.index_tree_oid.as_deref(),
            false,
        )
        .unwrap();
    let slot = service.lock_for_write(root.path());
    let guard = slot.lock().unwrap();
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    service.commit_detached(
        root.path().to_path_buf(),
        "req".into(),
        "test".into(),
        false,
        snapshot.head_oid.clone(),
        snapshot.index_tree_oid.clone(),
        Some(Box::new(move |frame| {
            let _ = tx.send(frame);
        })),
    );
    std::thread::sleep(Duration::from_millis(20));
    drop(guard);
    let frame = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(
        frame.contains("\"status\":\"succeeded\""),
        "frame was: {frame}"
    );
}

#[test]
fn detached_commit_keeps_expected_tree_after_workspace_cleanup() {
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    run(&["config", "user.name", "Test"]);
    run(&["config", "user.email", "test@example.com"]);
    run(&["config", "core.hooksPath", ".git/hooks"]);
    std::fs::write(root.path().join("file.txt"), "one\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    assert!(run(&["commit", "-m", "initial"]).status.success());
    let hook = root.path().join(".git/hooks/pre-commit");
    std::fs::create_dir_all(root.path().join(".git/hooks")).unwrap();
    std::fs::write(&hook, "#!/bin/sh\nsleep 0.2\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    std::fs::write(root.path().join("file.txt"), "two\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    let service = GitService::new();
    let snapshot = service.prepare_ai_snapshot(root.path()).unwrap();
    service
        .prepare_commit(
            root.path(),
            "test",
            snapshot.head_oid.as_deref(),
            snapshot.index_tree_oid.as_deref(),
            false,
        )
        .unwrap();
    let frame = finish_commit(
        &service,
        root.path(),
        "test",
        snapshot.head_oid.clone(),
        snapshot.index_tree_oid.clone(),
        false,
    );
    assert!(
        frame.contains("\"status\":\"succeeded\""),
        "frame was: {frame}"
    );
    assert!(
        frame.contains("\"hookChangedTree\":false"),
        "workspace cleanup must not erase the detached commit expected tree: {frame}"
    );
}

#[test]
fn commit_failure_preserves_hook_stderr() {
    // A pre-commit hook that rejects the commit must surface its stderr
    // in the failed outcome so the user can diagnose and retry.
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    // Ensure the repo-local hooks dir is used (the test host may have a
    // global core.hooksPath that would bypass .git/hooks).
    run(&["config", "core.hooksPath", ".git/hooks"]);
    std::fs::write(root.path().join("file.txt"), "one\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    // Make the initial commit before installing the failing hook.
    assert!(run(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "initial"
    ])
    .status
    .success());
    // Install a failing pre-commit hook for the second commit.
    let hook = root.path().join(".git/hooks/pre-commit");
    std::fs::create_dir_all(root.path().join(".git/hooks")).unwrap();
    std::fs::write(&hook, "#!/bin/sh\necho 'hook says no' >&2\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // Now stage a change the failing pre-commit hook will reject.
    std::fs::write(root.path().join("file.txt"), "two\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    let service = GitService::new();
    let snapshot = service.prepare_ai_snapshot(root.path()).unwrap();
    service
        .prepare_commit(
            root.path(),
            "test",
            snapshot.head_oid.as_deref(),
            snapshot.index_tree_oid.as_deref(),
            false,
        )
        .unwrap();
    let frame = finish_commit(
        &service,
        root.path(),
        "test",
        snapshot.head_oid.clone(),
        snapshot.index_tree_oid.clone(),
        false,
    );
    assert!(
        frame.contains("\"status\":\"failed\""),
        "expected failed, got: {frame}"
    );
    assert!(
        frame.contains("hook says no"),
        "expected hook stderr preserved, got: {frame}"
    );
}

#[test]
fn per_root_write_locks_do_not_block_other_workspaces() {
    // Different canonical roots get independent write locks, so a write
    // to workspace A must not make a concurrent write to workspace B
    // return "busy".
    let service = GitService::new();
    let root_a = tempfile::tempdir().unwrap();
    let root_b = tempfile::tempdir().unwrap();
    let slot_a = service.lock_for_write(root_a.path());
    let _guard_a = slot_a.lock().unwrap();
    // Acquiring the lock for root B must succeed even though root A is held.
    let slot_b = service.lock_for_write(root_b.path());
    let guard_b = slot_b.try_lock();
    assert!(
        guard_b.is_ok(),
        "different workspace root should not be blocked"
    );
}

#[test]
fn commit_detached_rejects_stale_index_after_prepare() {
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    std::fs::write(root.path().join("file.txt"), "one\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    assert!(run(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "initial"
    ])
    .status
    .success());
    std::fs::write(root.path().join("file.txt"), "two\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    let service = GitService::new();
    let snapshot = service.prepare_ai_snapshot(root.path()).unwrap();
    service
        .prepare_commit(
            root.path(),
            "test: commit",
            snapshot.head_oid.as_deref(),
            snapshot.index_tree_oid.as_deref(),
            false,
        )
        .unwrap();
    // Mutate the index after prepare_commit but before the detached commit runs.
    std::fs::write(root.path().join("other.txt"), "x\n").unwrap();
    assert!(run(&["add", "other.txt"]).status.success());
    let frame = finish_commit(
        &service,
        root.path(),
        "test: commit",
        snapshot.head_oid,
        snapshot.index_tree_oid,
        false,
    );
    assert!(
        frame.contains("\"status\":\"failed\""),
        "expected staged-change rejection, got: {frame}"
    );
    assert!(
        frame.contains("staged changed"),
        "expected staged changed, got: {frame}"
    );
}

#[test]
fn commit_detached_succeeds_for_unborn_repository() {
    let root = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["init"]).status.success());
    let _ = run(&["config", "user.name", "Test"]);
    let _ = run(&["config", "user.email", "test@example.com"]);
    std::fs::write(root.path().join("file.txt"), "one\n").unwrap();
    assert!(run(&["add", "file.txt"]).status.success());
    let service = GitService::new();
    let snapshot = service.prepare_ai_snapshot(root.path()).unwrap();
    assert_eq!(snapshot.head_oid, None);
    service
        .prepare_commit(
            root.path(),
            "test: unborn",
            snapshot.head_oid.as_deref(),
            snapshot.index_tree_oid.as_deref(),
            false,
        )
        .unwrap();
    let frame = finish_commit(
        &service,
        root.path(),
        "test: unborn",
        snapshot.head_oid.clone(),
        snapshot.index_tree_oid.clone(),
        false,
    );
    assert!(
        frame.contains("\"status\":\"succeeded\""),
        "expected succeeded for unborn first commit, got: {frame}"
    );
    // The unborn repo should now have a HEAD.
    assert!(root.path().join(".git/HEAD").exists());
}

// ── History panel (log / detail / commit diff) ──
use std::process::Command as StdCommand;

fn test_repo() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let run = |args: &[&str]| {
        let output = StdCommand::new("git")
            .current_dir(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    run(&["init", "-q", "-b", "main"]);
    run(&["config", "user.name", "Test"]);
    run(&["config", "user.email", "test@example.com"]);
    (dir, root)
}

fn test_commit(root: &Path, path: &str, content: &str, message: &str) -> String {
    std::fs::write(root.join(path), content).unwrap();
    let run = |args: &[&str]| {
        let output = StdCommand::new("git")
            .current_dir(root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    run(&["add", "-A"]);
    run(&["commit", "-q", "-m", message]);
    let output = StdCommand::new("git")
        .current_dir(root)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap();
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

#[test]
fn parses_diff_tree_name_status_z_flat_and_rename() {
    let files = parse_diff_tree_name_status_z(
        b"M\0a.txt\0A\0b.txt\0R100\0old.txt\0new.txt\0C75\0source\nname\0copy\"name\0\0",
    );
    assert_eq!(files.len(), 4);
    assert_eq!(files[0].status, "M");
    assert_eq!(files[0].path, "a.txt");
    assert_eq!(files[2].status, "R100");
    assert_eq!(files[2].path, "new.txt");
    assert_eq!(files[2].original_path.as_deref(), Some("old.txt"));
    assert_eq!(files[3].status, "C75");
    assert_eq!(files[3].original_path.as_deref(), Some("source\nname"));
    assert_eq!(files[3].path, "copy\"name");
}

#[test]
fn parses_diff_tree_name_status_z_empty_fields_and_missing_paths() {
    let files = parse_diff_tree_name_status_z(b"M\0A\0R50\0only-one\0\0");
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].status, "M");
    assert_eq!(files[0].path, "A");
}

#[test]
fn validate_oid_rejects_injection_and_bad_shape() {
    assert!(validate_oid(&"0".repeat(40)).is_ok());
    assert!(validate_oid(&"0".repeat(64)).is_ok());
    assert!(validate_oid("; rm -rf /").is_err());
    assert!(validate_oid("abc").is_err());
    assert!(validate_oid(&"g".repeat(40)).is_err());
}

#[test]
fn log_detail_and_commit_diff_preserve_empty_message_fields() {
    let (_dir, root) = test_repo();
    let awkward_name = if cfg!(windows) {
        "line_name.txt"
    } else {
        "line\nname.txt"
    };
    std::fs::write(root.join(awkward_name), "one\n").unwrap();
    let output = StdCommand::new("git")
        .current_dir(&root)
        .args(["add", "-A"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let output = StdCommand::new("git")
        .current_dir(&root)
        .args(["commit", "-q", "--allow-empty-message", "-m", ""])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let root_oid = String::from_utf8(
        StdCommand::new("git")
            .current_dir(&root)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_owned();
    let service = GitService::new();
    let page = service.log(&root, 50, None).unwrap();
    assert_eq!(page.commits.len(), 1);
    assert_eq!(page.commits[0].subject, "");
    let detail = service.log_detail(&root, &root_oid).unwrap();
    assert_eq!(detail.full_message, "");
    assert_eq!(detail.files[0].path, awkward_name);
    let diff = service
        .commit_diff(&root, &root_oid, awkward_name.as_bytes())
        .unwrap();
    assert_eq!(diff.comparison, "commit");
    assert!(diff.raw_patch.contains("+one"));
    let response = serde_json::to_value(&diff).unwrap();
    assert!(response.get("comparison").is_some());
    assert!(service.commit_diff(&root, &root_oid, b"missing").is_err());
}

#[test]
fn log_detail_trims_git_format_newline_but_preserves_message_body() {
    let (_dir, root) = test_repo();
    let message_path = root.join("message.txt");
    std::fs::write(&message_path, "subject\n\nbody\n").unwrap();
    let output = StdCommand::new("git")
        .current_dir(&root)
        .args(["commit", "--allow-empty", "-q", "-F", "message.txt"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let oid = String::from_utf8(
        StdCommand::new("git")
            .current_dir(&root)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_owned();
    let detail = GitService::new().log_detail(&root, &oid).unwrap();
    assert_eq!(detail.full_message, "subject\n\nbody");
    assert!(!detail.full_message.ends_with(['\r', '\n']));
}

#[test]
fn log_detail_marks_oversized_message_as_truncated() {
    let (_dir, root) = test_repo();
    let message_path = root.join("message.txt");
    std::fs::write(
        &message_path,
        format!("{}\n", "x".repeat(MAX_LOG_MESSAGE_BYTES + 1)),
    )
    .unwrap();
    let output = StdCommand::new("git")
        .current_dir(&root)
        .args(["commit", "--allow-empty", "-q", "-F", "message.txt"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let oid = String::from_utf8(
        StdCommand::new("git")
            .current_dir(&root)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_owned();
    let detail = GitService::new().log_detail(&root, &oid).unwrap();
    assert!(detail.message_truncated);
    assert!(detail.full_message.ends_with('…'));
}

#[test]
fn log_detail_and_commit_diff_detect_real_rename() {
    let (_dir, root) = test_repo();
    test_commit(&root, "old.txt", "content\n", "add old");
    let output = StdCommand::new("git")
        .current_dir(&root)
        .args(["mv", "old.txt", "new.txt"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let output = StdCommand::new("git")
        .current_dir(&root)
        .args(["commit", "-q", "-m", "rename"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let oid = String::from_utf8(
        StdCommand::new("git")
            .current_dir(&root)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_owned();
    let service = GitService::new();
    let detail = service.log_detail(&root, &oid).unwrap();
    assert_eq!(detail.files.len(), 1);
    assert!(detail.files[0].status.starts_with('R'));
    assert_eq!(detail.files[0].original_path.as_deref(), Some("old.txt"));
    assert_eq!(detail.files[0].path, "new.txt");
    let diff = service.commit_diff(&root, &oid, b"new.txt").unwrap();
    assert_eq!(diff.fallback_reason.as_deref(), Some("rename"));
}

#[test]
fn log_paginates_first_parent_and_stops_at_root() {
    let (_dir, root) = test_repo();
    let root_oid = test_commit(&root, "root.txt", "root\n", "root");
    let second_oid = test_commit(&root, "second.txt", "second\n", "second");
    let service = GitService::new();
    let first = service.log(&root, 1, None).unwrap();
    assert_eq!(first.commits[0].oid, second_oid);
    assert!(first.has_more);
    let second = service.log(&root, 1, Some(&second_oid)).unwrap();
    assert_eq!(second.commits[0].oid, root_oid);
    let end = service.log(&root, 1, Some(&root_oid)).unwrap();
    assert!(end.commits.is_empty());
    assert!(!end.has_more);
    let unknown = "0".repeat(40);
    assert!(service.log(&root, 1, Some(&unknown)).is_err());
}

#[test]
fn log_detail_and_commit_diff_use_first_parent_for_merges() {
    let (_dir, root) = test_repo();
    test_commit(&root, "base.txt", "base\n", "base");
    let run = |args: &[&str]| {
        let output = StdCommand::new("git")
            .current_dir(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    run(&["checkout", "-q", "-b", "side"]);
    test_commit(&root, "side.txt", "side\n", "side");
    run(&["checkout", "-q", "main"]);
    test_commit(&root, "main.txt", "main\n", "main");
    run(&["merge", "-q", "--no-ff", "-m", "merge", "side"]);
    let merge_oid = String::from_utf8(
        StdCommand::new("git")
            .current_dir(&root)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_owned();
    let service = GitService::new();
    let detail = service.log_detail(&root, &merge_oid).unwrap();
    let paths = detail
        .files
        .iter()
        .map(|file| file.path.as_str())
        .collect::<Vec<_>>();
    assert!(paths.contains(&"side.txt"));
    assert!(!paths.contains(&"main.txt"));
    let diff = service.commit_diff(&root, &merge_oid, b"side.txt").unwrap();
    assert!(diff.raw_patch.contains("+side"));
    assert!(service.commit_diff(&root, &merge_oid, b"main.txt").is_err());
}

#[test]
fn stage_and_discard_a_path_with_spaces() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let notes = root.path().join("my notes.md");
    std::fs::write(&notes, "base\n").unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["add", "--", "my notes.md"]).status.success());
    assert!(run(&["commit", "-m", "notes"]).status.success());
    std::fs::write(&notes, "changed\n").unwrap();
    let service = GitService::new();
    let status = service.status(root.path()).unwrap();
    let entry = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "my notes.md")
        .expect("the row keeps the full path");
    assert_eq!(
        BASE64.decode(&entry.path_bytes_base64).unwrap(),
        b"my notes.md"
    );
    service
        .write(root.path(), &[identity_for(entry, "changes")], "discard")
        .unwrap();
    assert_eq!(std::fs::read_to_string(&notes).unwrap(), "base\n");
    std::fs::write(&notes, "again\n").unwrap();
    let status = service.status(root.path()).unwrap();
    let entry = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "my notes.md")
        .unwrap();
    service
        .write(root.path(), &[identity_for(entry, "changes")], "stage")
        .unwrap();
    let staged = service.status(root.path()).unwrap();
    let entry = staged
        .entries
        .iter()
        .find(|entry| entry.display_path == "my notes.md")
        .unwrap();
    assert_eq!(entry.xy.as_deref().unwrap().as_bytes()[0], b'M');
    assert_eq!(std::fs::read_to_string(&notes).unwrap(), "again\n");
}

#[test]
fn discard_of_a_rename_checks_out_the_new_path() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    std::fs::write(root.path().join("old name.md"), "base\n").unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["add", "--", "old name.md"]).status.success());
    assert!(run(&["commit", "-m", "old"]).status.success());
    assert!(run(&["mv", "old name.md", "new name.md"]).status.success());
    std::fs::write(root.path().join("new name.md"), "base\nedited\n").unwrap();
    let service = GitService::new();
    let status = service.status(root.path()).unwrap();
    let entry = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "new name.md")
        .unwrap_or_else(|| {
            panic!(
                "missing rename row: {:?}",
                status
                    .entries
                    .iter()
                    .map(|entry| {
                        (
                            entry.display_path.clone(),
                            entry.xy.clone(),
                            entry.entry_kind.clone(),
                        )
                    })
                    .collect::<Vec<_>>()
            )
        });
    assert!(
        service.belongs_to_group(entry, "changes"),
        "xy {:?} kind {}",
        entry.xy,
        entry.entry_kind
    );
    service
        .write(root.path(), &[identity_for(entry, "changes")], "discard")
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(root.path().join("new name.md")).unwrap(),
        "base\n"
    );
    assert!(!root.path().join("old name.md").exists());
}

#[test]
fn half_staged_and_untracked_diffs_are_their_own_patches() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    std::fs::write(root.path().join("file.txt"), "base\nstaged\n").unwrap();
    assert!(run(&["add", "--", "file.txt"]).status.success());
    std::fs::write(root.path().join("file.txt"), "base\nstaged\nworktree\n").unwrap();
    std::fs::create_dir(root.path().join("notes")).unwrap();
    std::fs::write(root.path().join("notes").join("a.md"), "inside\n").unwrap();
    std::fs::write(root.path().join("loose.txt"), "hello\n").unwrap();
    let service = GitService::new();
    let status = service.status(root.path()).unwrap();
    let file = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "file.txt")
        .unwrap();
    let path = BASE64.decode(&file.path_bytes_base64).unwrap();
    let staged = service.diff(root.path(), "staged", &path).unwrap();
    let changes = service.diff(root.path(), "changes", &path).unwrap();
    assert!(staged.raw_patch.contains("+staged"), "{}", staged.raw_patch);
    assert!(
        !staged.raw_patch.contains("+worktree"),
        "{}",
        staged.raw_patch
    );
    assert!(
        changes.raw_patch.contains("+worktree"),
        "{}",
        changes.raw_patch
    );
    assert!(
        !changes.raw_patch.contains("+staged"),
        "{}",
        changes.raw_patch
    );
    assert_ne!(staged.raw_patch, changes.raw_patch);
    let nested = status
        .entries
        .iter()
        .find(|entry| entry.display_path.replace('\\', "/") == "notes/a.md")
        .expect("a new folder lists its files");
    let nested_diff = service
        .diff(
            root.path(),
            "untracked",
            &BASE64.decode(&nested.path_bytes_base64).unwrap(),
        )
        .unwrap();
    assert!(
        nested_diff.raw_patch.contains("+inside"),
        "{}",
        nested_diff.raw_patch
    );
    let loose = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "loose.txt")
        .unwrap();
    let loose_diff = service
        .diff(
            root.path(),
            "untracked",
            &BASE64.decode(&loose.path_bytes_base64).unwrap(),
        )
        .unwrap();
    assert!(
        loose_diff.raw_patch.contains("+hello"),
        "{}",
        loose_diff.raw_patch
    );
}

#[test]
fn file_at_head_accepts_double_dots_in_a_name_and_refuses_a_parent() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    std::fs::write(root.path().join("notes..md"), "keep\n").unwrap();
    let run = |args: &[&str]| {
        Command::new("git")
            .current_dir(root.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(run(&["add", "--", "notes..md"]).status.success());
    assert!(run(&["commit", "-m", "notes"]).status.success());
    let service = GitService::new();
    assert_eq!(
        service.file_at_head(root.path(), b"notes..md").unwrap(),
        ("keep\n".into(), true, false)
    );
    assert_eq!(
        service.file_at_head(root.path(), b"../x").unwrap_err(),
        "unauthorized path"
    );
    assert_eq!(
        service.file_at_head(root.path(), b"foo/../x").unwrap_err(),
        "unauthorized path"
    );
    assert!(service.file_at_head(root.path(), b"/etc/passwd").is_err());
    assert!(service.file_at_head(root.path(), b"").is_err());
    assert!(service.file_at_head(root.path(), b"a\0b").is_err());
}

#[test]
fn discard_untracked_uses_clean() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    std::fs::write(root.path().join("scratch.txt"), "tmp\n").unwrap();
    let service = GitService::new();
    let snapshot = service.status(root.path()).unwrap();
    let entry = snapshot
        .entries
        .iter()
        .find(|entry| entry.display_path == "scratch.txt")
        .unwrap();
    service
        .write(root.path(), &[identity_for(entry, "untracked")], "discard")
        .unwrap();
    assert!(!root.path().join("scratch.txt").exists());
}

#[test]
fn fetch_and_ff_pull_from_a_bare_remote() {
    let remote = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .args(["init", "--bare"])
        .arg(remote.path())
        .output()
        .unwrap()
        .status
        .success());
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["remote", "add", "origin"])
        .arg(remote.path())
        .output()
        .unwrap()
        .status
        .success());
    let service = GitService::new();
    service.push(root.path()).unwrap();
    std::fs::write(root.path().join("file.txt"), "remote\n").unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["commit", "-am", "remote-ahead"])
        .output()
        .unwrap()
        .status
        .success());
    service.push(root.path()).unwrap();

    let other = tempfile::tempdir().unwrap();
    // The clone (and a later pull) checks the file out. Host-wide
    // `core.autocrlf=true` or `* text=auto` would turn "\n" into "\r\n".
    assert!(Command::new("git")
        .env("GIT_ATTR_NOSYSTEM", "1")
        .args(["-c", "core.autocrlf=false", "-c", "core.eol=lf", "clone"])
        .arg(remote.path())
        .arg(other.path())
        .output()
        .unwrap()
        .status
        .success());
    pin_literal_checkout(other.path());
    let _ = Command::new("git")
        .current_dir(other.path())
        .args(["config", "user.name", "Test"])
        .output();
    let _ = Command::new("git")
        .current_dir(other.path())
        .args(["config", "user.email", "test@example.com"])
        .output();
    service.fetch(other.path()).unwrap();
    service.pull(other.path()).unwrap();
    assert_eq!(
        std::fs::read_to_string(other.path().join("file.txt")).unwrap(),
        "remote\n"
    );
}

#[test]
fn pull_ff_only_reports_diverged_branches() {
    let remote = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .args(["init", "--bare"])
        .arg(remote.path())
        .output()
        .unwrap()
        .status
        .success());
    let first = tempfile::tempdir().unwrap();
    init_repo_with_commit(first.path());
    assert!(Command::new("git")
        .current_dir(first.path())
        .args(["remote", "add", "origin"])
        .arg(remote.path())
        .output()
        .unwrap()
        .status
        .success());
    let service = GitService::new();
    service.push(first.path()).unwrap();

    let second = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .args(["clone"])
        .arg(remote.path())
        .arg(second.path())
        .output()
        .unwrap()
        .status
        .success());
    let _ = Command::new("git")
        .current_dir(second.path())
        .args(["config", "user.name", "Test"])
        .output();
    let _ = Command::new("git")
        .current_dir(second.path())
        .args(["config", "user.email", "test@example.com"])
        .output();
    std::fs::write(second.path().join("file.txt"), "second\n").unwrap();
    assert!(Command::new("git")
        .current_dir(second.path())
        .args(["commit", "-am", "second"])
        .output()
        .unwrap()
        .status
        .success());
    assert!(Command::new("git")
        .current_dir(second.path())
        .args(["push"])
        .output()
        .unwrap()
        .status
        .success());

    std::fs::write(first.path().join("file.txt"), "first\n").unwrap();
    assert!(Command::new("git")
        .current_dir(first.path())
        .args(["commit", "-am", "first"])
        .output()
        .unwrap()
        .status
        .success());
    let error = service.pull(first.path()).expect_err("diverged pull");
    assert_eq!(error, super::remote::PULL_DIVERGED);
}

#[test]
fn amend_rewrites_the_last_commit_message() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    std::fs::write(root.path().join("file.txt"), "amended\n").unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["add", "file.txt"])
        .output()
        .unwrap()
        .status
        .success());
    let service = GitService::new();
    let snapshot = service.prepare_ai_snapshot(root.path()).unwrap();
    service
        .prepare_commit(
            root.path(),
            "test: amend",
            snapshot.head_oid.as_deref(),
            snapshot.index_tree_oid.as_deref(),
            false,
        )
        .unwrap();
    let frame = finish_commit(
        &service,
        root.path(),
        "test: amend",
        snapshot.head_oid,
        snapshot.index_tree_oid,
        true,
    );
    assert!(
        frame.contains("\"status\":\"succeeded\""),
        "frame was: {frame}"
    );
    let log = Command::new("git")
        .current_dir(root.path())
        .args(["log", "-1", "--pretty=%s"])
        .output()
        .unwrap();
    assert_eq!(String::from_utf8_lossy(&log.stdout).trim(), "test: amend");
    let count = Command::new("git")
        .current_dir(root.path())
        .args(["rev-list", "--count", "HEAD"])
        .output()
        .unwrap();
    assert_eq!(String::from_utf8_lossy(&count.stdout).trim(), "1");
}

#[test]
fn branches_and_checkout_create_switch() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let service = GitService::new();
    let before = service.branches(root.path()).unwrap();
    assert!(before.iter().any(|branch| branch.current));
    service.checkout(root.path(), "topic", true).unwrap();
    let after = service.branches(root.path()).unwrap();
    let topic = after.iter().find(|branch| branch.name == "topic").unwrap();
    assert!(topic.current);
    service
        .checkout(root.path(), &before[0].name, false)
        .unwrap();
    let restored = service.branches(root.path()).unwrap();
    assert!(restored
        .iter()
        .any(|branch| branch.name == before[0].name && branch.current));
}

fn commit_all(root: &Path, message: &str) {
    assert!(Command::new("git")
        .current_dir(root)
        .args(["add", "-A"])
        .status()
        .unwrap()
        .success());
    assert!(Command::new("git")
        .current_dir(root)
        .args(["commit", "-m", message])
        .status()
        .unwrap()
        .success());
}

#[test]
fn worktree_merges_cleanly_and_aborts_a_conflict() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let service = GitService::new();
    let base = service.current_branch(root.path()).unwrap().unwrap();
    let linked = service
        .worktree_add(root.path(), "feat", &base, home.path())
        .unwrap();
    assert_eq!(
        super::worktree_link::main_checkout_of(&linked)
            .unwrap()
            .canonicalize()
            .unwrap(),
        root.path().canonicalize().unwrap()
    );
    std::fs::write(linked.join("added.txt"), "from the worktree\n").unwrap();
    commit_all(&linked, "add a file");
    let merged = service.merge_branch(root.path(), "feat").unwrap();
    assert!(merged.merged);
    assert_eq!(merged.into, base);
    assert!(root.path().join("added.txt").is_file());

    std::fs::write(root.path().join("file.txt"), "primary\n").unwrap();
    commit_all(root.path(), "primary edit");
    std::fs::write(linked.join("file.txt"), "worktree\n").unwrap();
    commit_all(&linked, "worktree edit");
    let conflict = service.merge_branch(root.path(), "feat").unwrap();
    assert!(!conflict.merged);
    assert!(conflict.conflicts.iter().any(|path| path == "file.txt"));
    assert!(!root.path().join(".git").join("MERGE_HEAD").exists());
    assert!(service.is_clean(root.path(), false).unwrap());

    std::fs::write(linked.join("new.txt"), "tracked in the worktree\n").unwrap();
    commit_all(&linked, "add new");
    std::fs::write(root.path().join("new.txt"), "untracked in the primary\n").unwrap();
    let blocked = service.merge_branch(root.path(), "feat").unwrap_err();
    assert!(!blocked.is_empty());
}

#[test]
fn removing_a_dirty_worktree_needs_force_and_keeps_the_branch() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let service = GitService::new();
    let base = service.current_branch(root.path()).unwrap().unwrap();
    let linked = service
        .worktree_add(root.path(), "feat", &base, home.path())
        .unwrap();
    std::fs::write(linked.join("dirty.txt"), "not committed\n").unwrap();
    assert!(service.is_clean(&linked, false).unwrap());
    assert!(!service.is_clean(&linked, true).unwrap());
    assert!(service
        .worktree_remove(root.path(), &linked, false)
        .is_err());
    service.worktree_remove(root.path(), &linked, true).unwrap();
    assert!(!linked.exists());
    let branch = Command::new("git")
        .current_dir(root.path())
        .args(["show-ref", "--verify", "--quiet", "refs/heads/feat"])
        .status()
        .unwrap();
    assert!(branch.success());
}

#[test]
fn a_git_child_that_never_exits_errors_at_the_deadline() {
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    let mut command = Command::new("git");
    crate::platform::windows_child::hide_console(&mut command);
    command
        .current_dir(std::env::temp_dir())
        .args(["hash-object", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let started = Instant::now();
    let error = run_git(command, Duration::from_millis(300)).unwrap_err();
    assert!(
        error.contains("timed out"),
        "expected a deadline error, got {error}"
    );
    let elapsed = started.elapsed();
    assert!(
        elapsed < Duration::from_secs(3),
        "deadline took {elapsed:?}"
    );
}

#[test]
fn head_diff_is_staged_and_unstaged_and_works_without_commits() {
    let root = tempfile::tempdir().unwrap();
    init_repo_with_commit(root.path());
    let run = |dir: &std::path::Path, args: &[&str]| {
        let output = Command::new("git")
            .current_dir(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    std::fs::write(root.path().join("file.txt"), "base\nstaged\n").unwrap();
    run(root.path(), &["add", "--", "file.txt"]);
    std::fs::write(root.path().join("file.txt"), "base\nstaged\nworktree\n").unwrap();
    let service = GitService::new();
    let status = service.status(root.path()).unwrap();
    let file = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "file.txt")
        .unwrap();
    let path = BASE64.decode(&file.path_bytes_base64).unwrap();
    let patch = service.diff(root.path(), "head", &path).unwrap();
    assert!(patch.raw_patch.contains("+staged"), "{}", patch.raw_patch);
    assert!(patch.raw_patch.contains("+worktree"), "{}", patch.raw_patch);
    assert_eq!(
        service
            .diff(root.path(), "head", b"missing.txt")
            .unwrap_err(),
        "stale path"
    );

    let fresh = tempfile::tempdir().unwrap();
    run(fresh.path(), &["init"]);
    let _ = Command::new("git")
        .current_dir(fresh.path())
        .args(["config", "user.name", "Test"])
        .output();
    let _ = Command::new("git")
        .current_dir(fresh.path())
        .args(["config", "user.email", "test@example.com"])
        .output();
    std::fs::write(fresh.path().join("new.txt"), "hello\n").unwrap();
    run(fresh.path(), &["add", "--", "new.txt"]);
    std::fs::write(fresh.path().join("loose.txt"), "plain\n").unwrap();
    let status = service.status(fresh.path()).unwrap();
    let added = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "new.txt")
        .unwrap();
    let added_patch = service
        .diff(
            fresh.path(),
            "head",
            &BASE64.decode(&added.path_bytes_base64).unwrap(),
        )
        .unwrap();
    assert!(
        added_patch.raw_patch.contains("+hello"),
        "{}",
        added_patch.raw_patch
    );
    let loose = status
        .entries
        .iter()
        .find(|entry| entry.display_path == "loose.txt")
        .unwrap();
    let loose_patch = service
        .diff(
            fresh.path(),
            "head",
            &BASE64.decode(&loose.path_bytes_base64).unwrap(),
        )
        .unwrap();
    assert!(
        loose_patch.raw_patch.contains("+plain"),
        "{}",
        loose_patch.raw_patch
    );
}
