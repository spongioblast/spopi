// ABOUTME: Ripgrep-backed workspace search for the Files sidebar.
// ABOUTME: Names match in either backend; content regex needs `rg` on PATH.

use regex::RegexBuilder;
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::Instant;

const MAX_HITS: usize = 200;
/// In names-and-content mode, file names leave room for content hits.
const MAX_NAME_HITS_WITH_CONTENT: usize = 50;
const MAX_FILE_BYTES: u64 = 512 * 1024;
const SEARCH_DEADLINE_MS: u128 = 4000;
pub(crate) const REGEX_NEEDS_RIPGREP: &str = "regex_needs_ripgrep";
pub(crate) const INVALID_REGEX: &str = "invalid_regex";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub line: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub query: String,
    pub hits: Vec<SearchHit>,
    pub backend: String,
    pub truncated: bool,
}

/// Defaults: case-insensitive literal search of names and file contents.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SearchOptions {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
    /// True searches file names only. False also searches file contents.
    pub names: bool,
}

pub fn search_workspace(
    root: &Path,
    query: &str,
    options: &SearchOptions,
) -> Result<SearchResult, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("query is required".into());
    }
    if query.len() > 200 {
        return Err("query is too long".into());
    }
    // `rg` is not bundled. A missing binary falls through to the walk.
    match search_with_ripgrep(root, query, options)? {
        Some(result) => Ok(result),
        None => search_by_walk(root, query, options),
    }
}

fn ripgrep_file_args() -> Vec<String> {
    vec!["--no-config".to_string(), "--files".to_string()]
}

fn ripgrep_args(query: &str, options: &SearchOptions) -> Vec<String> {
    let mut args = vec![
        "--no-config".to_string(),
        "--json".to_string(),
        "--max-count".to_string(),
        "20".to_string(),
        "--max-filesize".to_string(),
        "512K".to_string(),
        "-n".to_string(),
        "--no-heading".to_string(),
    ];
    // Defaults stay: no `--hidden`, no `--no-ignore`. A personal ripgreprc
    // must not turn those on, so the binary is started with `--no-config`.
    if !options.regex {
        args.push("--fixed-strings".to_string());
    }
    if options.case_sensitive {
        args.push("--case-sensitive".to_string());
    } else {
        args.push("--ignore-case".to_string());
    }
    if options.whole_word {
        args.push("--word-regexp".to_string());
    }
    // `-e` then `--` so a query that starts with `-` is a pattern, not a flag.
    args.push("-e".to_string());
    args.push(query.to_string());
    args.push("--".to_string());
    args
}

fn list_ripgrep_files(root: &Path) -> Option<Vec<String>> {
    let mut command = Command::new("rg");
    crate::platform::windows_child::hide_console(&mut command);
    let output = command
        .current_dir(root)
        .args(ripgrep_file_args())
        .output()
        .ok()?;
    match output.status.code() {
        Some(0) | Some(1) => Some(parse_rg_files(&output.stdout)),
        _ => None,
    }
}

fn parse_rg_files(stdout: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(stdout)
        .lines()
        .filter(|line| !line.is_empty())
        .map(|line| line.replace('\\', "/"))
        .collect()
}

fn search_with_ripgrep(
    root: &Path,
    query: &str,
    options: &SearchOptions,
) -> Result<Option<SearchResult>, String> {
    let Some(files) = list_ripgrep_files(root) else {
        return Ok(None);
    };
    let matcher = NameMatcher::compile(query, options)?;
    let (name_hits, names_truncated) =
        collect_name_hits(&files, query, options, &matcher, name_limit(options));
    if options.names {
        return Ok(Some(SearchResult {
            query: query.to_string(),
            hits: name_hits,
            backend: "rg".into(),
            truncated: names_truncated,
        }));
    }
    let Some(content) = search_content_with_ripgrep(root, query, options)? else {
        return Ok(None);
    };
    let (hits, truncated) = merge_hits(name_hits, content.hits, content.truncated, MAX_HITS);
    let truncated = truncated || names_truncated;
    Ok(Some(SearchResult {
        query: query.to_string(),
        hits,
        backend: "rg".into(),
        truncated,
    }))
}

fn search_content_with_ripgrep(
    root: &Path,
    query: &str,
    options: &SearchOptions,
) -> Result<Option<SearchResult>, String> {
    let mut command = Command::new("rg");
    crate::platform::windows_child::hide_console(&mut command);
    let output = match command
        .current_dir(root)
        .args(ripgrep_args(query, options))
        .output()
    {
        Ok(output) => output,
        Err(_) => return Ok(None),
    };
    match output.status.code() {
        Some(0) | Some(1) => Ok(Some(parse_rg_stdout(query, &output.stdout))),
        Some(2) if options.regex => {
            let stderr = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
            if stderr.contains("regex") {
                Err(INVALID_REGEX.into())
            } else {
                Err("search_failed".into())
            }
        }
        _ => Ok(None),
    }
}

fn parse_rg_stdout(query: &str, stdout: &[u8]) -> SearchResult {
    let mut hits = Vec::new();
    let mut truncated = false;
    for line in String::from_utf8_lossy(stdout).lines() {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if value.get("type").and_then(|v| v.as_str()) != Some("match") {
            continue;
        }
        let Some(data) = value.get("data") else {
            continue;
        };
        let path = data
            .pointer("/path/text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .replace('\\', "/");
        let line_no = data
            .pointer("/line_number")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let text = data
            .pointer("/lines/text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim_end()
            .to_string();
        if path.is_empty() {
            continue;
        }
        hits.push(SearchHit {
            path,
            line: line_no,
            text,
        });
        if hits.len() >= MAX_HITS {
            truncated = true;
            break;
        }
    }
    SearchResult {
        query: query.to_string(),
        hits,
        backend: "rg".into(),
        truncated,
    }
}

fn collect_name_hits(
    files: &[String],
    query: &str,
    options: &SearchOptions,
    matcher: &NameMatcher,
    limit: usize,
) -> (Vec<SearchHit>, bool) {
    let mut hits = Vec::new();
    for path in files {
        if !matcher.matches(path, query, options) {
            continue;
        }
        if hits.len() >= limit {
            return (hits, true);
        }
        hits.push(name_hit(path));
    }
    (hits, false)
}

fn name_limit(options: &SearchOptions) -> usize {
    if options.names {
        MAX_HITS
    } else {
        MAX_NAME_HITS_WITH_CONTENT
    }
}

fn name_hit(path: &str) -> SearchHit {
    SearchHit {
        path: path.to_string(),
        line: 0,
        text: String::new(),
    }
}

fn merge_hits(
    mut name_hits: Vec<SearchHit>,
    content_hits: Vec<SearchHit>,
    content_truncated: bool,
    limit: usize,
) -> (Vec<SearchHit>, bool) {
    let room = limit.saturating_sub(name_hits.len());
    let truncated = content_truncated || content_hits.len() > room;
    name_hits.extend(content_hits.into_iter().take(room));
    (name_hits, truncated)
}

/// Path regex uses the `regex` crate, which is already linked into this binary.
/// `rg --files` has no filename pattern, so name matching is done after the list.
struct NameMatcher {
    pattern: Option<regex::Regex>,
}

impl NameMatcher {
    fn compile(query: &str, options: &SearchOptions) -> Result<Self, String> {
        if !options.regex {
            return Ok(Self { pattern: None });
        }
        // `--word-regexp` wraps the pattern in word boundaries. Do the same here.
        let source = if options.whole_word {
            format!(r"\b(?:{query})\b")
        } else {
            query.to_string()
        };
        let pattern = RegexBuilder::new(&source)
            .case_insensitive(!options.case_sensitive)
            .build()
            .map_err(|_| INVALID_REGEX.to_string())?;
        Ok(Self {
            pattern: Some(pattern),
        })
    }

    fn matches(&self, path: &str, query: &str, options: &SearchOptions) -> bool {
        match &self.pattern {
            Some(pattern) => pattern.is_match(path),
            None => line_matches(path, query, options),
        }
    }
}

fn search_by_walk(
    root: &Path,
    query: &str,
    options: &SearchOptions,
) -> Result<SearchResult, String> {
    // A content regular expression needs ripgrep. Name matching compiles here.
    if options.regex && !options.names {
        return Err(REGEX_NEEDS_RIPGREP.into());
    }
    let matcher = NameMatcher::compile(query, options)?;
    let mut hits = Vec::new();
    let mut truncated = false;
    let started = Instant::now();
    let names = WalkQuery {
        query,
        options,
        matcher: &matcher,
        mode: WalkMode::Names,
        limit: name_limit(options),
    };
    walk(root, root, &names, &mut hits, &mut truncated, started)?;
    let out_of_time = started.elapsed().as_millis() > SEARCH_DEADLINE_MS;
    if !options.names && !out_of_time {
        let mut content = Vec::new();
        let content_query = WalkQuery {
            query,
            options,
            matcher: &matcher,
            mode: WalkMode::Content,
            limit: MAX_HITS - hits.len(),
        };
        let mut content_truncated = false;
        walk(
            root,
            root,
            &content_query,
            &mut content,
            &mut content_truncated,
            started,
        )?;
        hits.extend(content);
        truncated = truncated || content_truncated;
    }
    Ok(SearchResult {
        query: query.to_string(),
        hits,
        backend: "walk".into(),
        truncated,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum WalkMode {
    Names,
    Content,
}

struct WalkQuery<'a> {
    query: &'a str,
    options: &'a SearchOptions,
    matcher: &'a NameMatcher,
    mode: WalkMode,
    limit: usize,
}

fn walk(
    root: &Path,
    dir: &Path,
    query: &WalkQuery<'_>,
    hits: &mut Vec<SearchHit>,
    truncated: &mut bool,
    started: Instant,
) -> Result<(), String> {
    if *truncated || hits.len() >= query.limit {
        *truncated = true;
        return Ok(());
    }
    if started.elapsed().as_millis() > SEARCH_DEADLINE_MS {
        *truncated = true;
        return Ok(());
    }
    let entries = fs::read_dir(dir).map_err(|error| error.to_string())?;
    for entry in entries {
        if *truncated || hits.len() >= query.limit {
            *truncated = true;
            return Ok(());
        }
        if started.elapsed().as_millis() > SEARCH_DEADLINE_MS {
            *truncated = true;
            return Ok(());
        }
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        let name = entry.file_name();
        if skipped_entry_name(&name.to_string_lossy()) {
            continue;
        }
        if path.is_dir() {
            walk(root, &path, query, hits, truncated, started)?;
            if *truncated || hits.len() >= query.limit {
                *truncated = true;
                return Ok(());
            }
            continue;
        }
        match query.mode {
            WalkMode::Names => {
                let relative = relative_path(root, &path);
                if query.matcher.matches(&relative, query.query, query.options) {
                    hits.push(name_hit(&relative));
                }
            }
            WalkMode::Content => search_file(root, &path, query, hits, truncated),
        }
        if *truncated || hits.len() >= query.limit {
            *truncated = true;
            return Ok(());
        }
    }
    Ok(())
}

fn skipped_entry_name(name: &str) -> bool {
    name.starts_with('.')
        || name == "node_modules"
        || name == "target"
        || name == "dist"
        || name == "cargo-target"
}

fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn search_file(
    root: &Path,
    path: &Path,
    query: &WalkQuery<'_>,
    hits: &mut Vec<SearchHit>,
    truncated: &mut bool,
) {
    if hits.len() >= query.limit {
        *truncated = true;
        return;
    }
    let relative = relative_path(root, path);
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    if meta.len() == 0 || meta.len() > MAX_FILE_BYTES {
        return;
    }
    let Ok(text) = fs::read_to_string(path) else {
        return;
    };
    for (index, line) in text.lines().enumerate() {
        if !line_matches(line, query.query, query.options) {
            continue;
        }
        hits.push(SearchHit {
            path: relative.clone(),
            line: (index + 1) as u32,
            text: line.trim_end().to_string(),
        });
        if hits.len() >= query.limit {
            *truncated = true;
            return;
        }
    }
}

fn line_matches(line: &str, query: &str, options: &SearchOptions) -> bool {
    if options.whole_word {
        whole_word_match(line, query, options.case_sensitive)
    } else if options.case_sensitive {
        line.contains(query)
    } else if line.is_ascii() && query.is_ascii() {
        line.to_ascii_lowercase()
            .contains(&query.to_ascii_lowercase())
    } else {
        line.to_lowercase().contains(&query.to_lowercase())
    }
}

fn whole_word_match(line: &str, query: &str, case_sensitive: bool) -> bool {
    let chars: Vec<char> = line.chars().collect();
    let needle: Vec<char> = query.chars().collect();
    if needle.is_empty() || needle.len() > chars.len() {
        return false;
    }
    let mut index = 0;
    while index + needle.len() <= chars.len() {
        if same_chars(&chars[index..index + needle.len()], &needle, case_sensitive) {
            let before = index == 0 || !is_word_char(chars[index - 1]);
            let after_at = index + needle.len();
            let after = after_at == chars.len() || !is_word_char(chars[after_at]);
            if before && after {
                return true;
            }
        }
        index += 1;
    }
    false
}

fn same_chars(left: &[char], right: &[char], case_sensitive: bool) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .all(|(a, b)| char_eq(*a, *b, case_sensitive))
}

fn char_eq(left: char, right: char, case_sensitive: bool) -> bool {
    if case_sensitive || left == right {
        return left == right;
    }
    if left.is_ascii() && right.is_ascii() {
        return left.eq_ignore_ascii_case(&right);
    }
    let folded_left: String = left.to_lowercase().collect();
    let folded_right: String = right.to_lowercase().collect();
    folded_left == folded_right
}

fn is_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_tree(root: &Path) {
        fs::write(root.join("alpha.rs"), "fn hello_world() {}\n").unwrap();
        fs::create_dir(root.join("src")).unwrap();
        fs::write(root.join("src").join("lib.rs"), "pub fn unused() {}\n").unwrap();
    }

    fn rg_installed() -> bool {
        Command::new("rg")
            .arg("--version")
            .output()
            .is_ok_and(|output| output.status.success())
    }

    fn sorted_paths(hits: &[SearchHit]) -> Vec<&str> {
        let mut paths: Vec<&str> = hits.iter().map(|hit| hit.path.as_str()).collect();
        paths.sort_unstable();
        paths
    }

    #[test]
    fn walk_finds_a_line_in_a_temp_workspace() {
        let root = tempfile::tempdir().unwrap();
        write_tree(root.path());
        let result = search_by_walk(root.path(), "hello_world", &SearchOptions::default()).unwrap();
        assert_eq!(result.backend, "walk");
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].path, "alpha.rs");
        assert_eq!(result.hits[0].line, 1);
    }

    #[test]
    fn empty_query_is_rejected() {
        let root = tempfile::tempdir().unwrap();
        assert!(search_workspace(root.path(), "   ", &SearchOptions::default()).is_err());
    }

    #[test]
    fn ripgrep_args_cover_each_flag_and_a_dash_query() {
        let sensitive = ripgrep_args(
            "-hidden",
            &SearchOptions {
                case_sensitive: true,
                whole_word: true,
                ..SearchOptions::default()
            },
        );
        assert!(sensitive.contains(&"--fixed-strings".to_string()));
        assert!(sensitive.contains(&"--case-sensitive".to_string()));
        assert!(!sensitive.iter().any(|arg| arg == "--ignore-case"));
        assert!(sensitive.contains(&"--word-regexp".to_string()));
        assert!(!sensitive.iter().any(|arg| arg.starts_with("--glob")));
        assert!(!sensitive
            .iter()
            .any(|arg| arg == "--hidden" || arg == "--no-ignore"));
        let pattern_at = sensitive.iter().position(|arg| arg == "-e").unwrap();
        assert_eq!(sensitive[pattern_at + 1], "-hidden");
        assert_eq!(sensitive[pattern_at + 2], "--");

        let regex = ripgrep_args(
            "a+",
            &SearchOptions {
                regex: true,
                ..SearchOptions::default()
            },
        );
        assert!(!regex.iter().any(|arg| arg == "--fixed-strings"));
        assert!(regex.contains(&"--ignore-case".to_string()));
        assert!(!regex.iter().any(|arg| arg == "--word-regexp"));
        assert_eq!(
            ripgrep_file_args(),
            vec!["--no-config".to_string(), "--files".to_string()]
        );
    }

    #[test]
    fn ripgrep_file_list_normalizes_separators() {
        let files = parse_rg_files(b"src\\lib.rs\nnote.txt\n\n");
        assert_eq!(
            files,
            vec!["src/lib.rs".to_string(), "note.txt".to_string()]
        );
    }

    #[test]
    fn name_hits_take_the_front_of_the_shared_cap() {
        let names = vec![name_hit("a.rs"), name_hit("b.rs")];
        let content = vec![
            SearchHit {
                path: "c.rs".into(),
                line: 1,
                text: "c".into(),
            },
            SearchHit {
                path: "a.rs".into(),
                line: 2,
                text: "a".into(),
            },
            SearchHit {
                path: "d.rs".into(),
                line: 3,
                text: "d".into(),
            },
        ];
        let (hits, truncated) = merge_hits(names, content, false, 4);
        assert!(truncated);
        assert_eq!(hits.len(), 4);
        assert_eq!(hits[0].line, 0);
        assert_eq!(hits[1].path, "b.rs");
        assert_eq!(hits[2].path, "c.rs");
        assert_eq!(hits[2].line, 1);
        assert_eq!(hits[3].path, "a.rs");
        assert_eq!(hits[3].line, 2);
    }

    #[test]
    fn many_name_hits_leave_room_for_content() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..(MAX_NAME_HITS_WITH_CONTENT + 10) {
            fs::write(root.path().join(format!("item{index}.txt")), "empty\n").unwrap();
        }
        fs::write(root.path().join("other.txt"), "item inside\n").unwrap();
        let both = search_by_walk(root.path(), "item", &SearchOptions::default()).unwrap();
        let names = both.hits.iter().filter(|hit| hit.line == 0).count();
        assert_eq!(names, MAX_NAME_HITS_WITH_CONTENT);
        assert!(both.truncated);
        assert!(both
            .hits
            .iter()
            .any(|hit| hit.path == "other.txt" && hit.line == 1));

        let only_names = SearchOptions {
            names: true,
            ..SearchOptions::default()
        };
        let listed = search_by_walk(root.path(), "item", &only_names).unwrap();
        assert_eq!(listed.hits.len(), MAX_NAME_HITS_WITH_CONTENT + 10);
    }

    #[test]
    fn walk_is_case_insensitive_until_case_is_on() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("note.txt"), "Foo\nfoo\n").unwrap();
        let loose = search_by_walk(root.path(), "foo", &SearchOptions::default()).unwrap();
        assert_eq!(loose.hits.len(), 2);
        let strict = search_by_walk(
            root.path(),
            "foo",
            &SearchOptions {
                case_sensitive: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        assert_eq!(strict.hits.len(), 1);
        assert_eq!(strict.hits[0].text, "foo");
    }

    #[test]
    fn walk_whole_word_does_not_match_inside_an_identifier() {
        let root = tempfile::tempdir().unwrap();
        fs::write(
            root.path().join("note.txt"),
            "hello\nhello_world\nSay hello.\n",
        )
        .unwrap();
        let result = search_by_walk(
            root.path(),
            "hello",
            &SearchOptions {
                whole_word: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        let lines: Vec<u32> = result.hits.iter().map(|hit| hit.line).collect();
        assert_eq!(lines, vec![1, 3]);
    }

    #[test]
    fn walk_finds_a_query_that_starts_with_a_dash() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("note.txt"), "keep -hidden here\n").unwrap();
        let result = search_by_walk(root.path(), "-hidden", &SearchOptions::default()).unwrap();
        assert_eq!(result.hits.len(), 1);
        assert!(result.hits[0].text.contains("-hidden"));
    }

    #[test]
    fn walk_skips_hidden_files_and_ignored_directories() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join(".secret"), "needle\n").unwrap();
        fs::create_dir(root.path().join("node_modules")).unwrap();
        fs::write(root.path().join("node_modules").join("pkg.js"), "needle\n").unwrap();
        fs::write(root.path().join("visible.txt"), "needle\n").unwrap();
        let result = search_by_walk(root.path(), "needle", &SearchOptions::default()).unwrap();
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].path, "visible.txt");
    }

    #[test]
    fn walk_names_honor_case_and_whole_word() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("src")).unwrap();
        fs::write(root.path().join("src").join("Hello.rs"), "x\n").unwrap();
        fs::write(root.path().join("src").join("hello_world.rs"), "x\n").unwrap();
        fs::write(root.path().join("hello.rs"), "x\n").unwrap();

        let loose = search_by_walk(
            root.path(),
            "hello",
            &SearchOptions {
                names: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        assert_eq!(
            sorted_paths(&loose.hits),
            vec!["hello.rs", "src/Hello.rs", "src/hello_world.rs"]
        );
        assert!(loose
            .hits
            .iter()
            .all(|hit| hit.line == 0 && hit.text.is_empty()));

        let strict = search_by_walk(
            root.path(),
            "hello",
            &SearchOptions {
                names: true,
                case_sensitive: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        assert_eq!(
            sorted_paths(&strict.hits),
            vec!["hello.rs", "src/hello_world.rs"]
        );

        let word = search_by_walk(
            root.path(),
            "hello",
            &SearchOptions {
                names: true,
                whole_word: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        assert_eq!(sorted_paths(&word.hits), vec!["hello.rs", "src/Hello.rs"]);
    }

    #[test]
    fn walk_names_regex_honors_case_and_whole_word() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("src")).unwrap();
        fs::write(root.path().join("a.js"), "x\n").unwrap();
        fs::write(root.path().join("a.ts"), "x\n").unwrap();
        fs::write(root.path().join("src").join("b.js"), "x\n").unwrap();
        fs::write(root.path().join("src").join("b.jsx"), "x\n").unwrap();
        fs::write(root.path().join("src").join("Hello.rs"), "x\n").unwrap();
        fs::write(root.path().join("src").join("hello_world.rs"), "x\n").unwrap();

        let js = search_by_walk(
            root.path(),
            r"\.js$",
            &SearchOptions {
                names: true,
                regex: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        assert_eq!(sorted_paths(&js.hits), vec!["a.js", "src/b.js"]);
        assert!(js.hits.iter().all(|hit| hit.line == 0));

        let loose = search_by_walk(
            root.path(),
            "hello",
            &SearchOptions {
                names: true,
                regex: true,
                whole_word: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        assert_eq!(loose.hits.len(), 1);
        assert_eq!(loose.hits[0].path, "src/Hello.rs");

        let strict = search_by_walk(
            root.path(),
            "hello",
            &SearchOptions {
                names: true,
                regex: true,
                whole_word: true,
                case_sensitive: true,
            },
        )
        .unwrap();
        assert!(strict.hits.is_empty());
    }

    #[test]
    fn names_regex_rejects_an_invalid_pattern() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("a.js"), "x\n").unwrap();
        let error = search_by_walk(
            root.path(),
            "(",
            &SearchOptions {
                names: true,
                regex: true,
                ..SearchOptions::default()
            },
        )
        .unwrap_err();
        assert_eq!(error, INVALID_REGEX);
    }

    #[test]
    fn walk_names_skip_hidden_files_and_the_fixed_directories() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join(".note"), "x\n").unwrap();
        for dir in ["node_modules", "target", "dist", "cargo-target"] {
            fs::create_dir(root.path().join(dir)).unwrap();
            fs::write(root.path().join(dir).join("note.txt"), "x\n").unwrap();
        }
        fs::write(root.path().join("visible-note.txt"), "").unwrap();
        let result = search_by_walk(
            root.path(),
            "note",
            &SearchOptions {
                names: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].path, "visible-note.txt");
        assert_eq!(result.hits[0].line, 0);
    }

    #[test]
    fn walk_content_search_lists_name_hits_before_line_hits() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("src")).unwrap();
        fs::write(root.path().join("note.txt"), "see note\n").unwrap();
        fs::write(root.path().join("readme.md"), "a note here\n").unwrap();
        fs::write(root.path().join("src").join("note.rs"), "nope\n").unwrap();
        let result = search_by_walk(root.path(), "note", &SearchOptions::default()).unwrap();
        let split = result
            .hits
            .iter()
            .position(|hit| hit.line > 0)
            .unwrap_or(result.hits.len());
        assert!(result.hits[..split]
            .iter()
            .all(|hit| hit.line == 0 && hit.text.is_empty()));
        assert!(result.hits[split..].iter().all(|hit| hit.line > 0));
        assert_eq!(
            sorted_paths(&result.hits[..split]),
            vec!["note.txt", "src/note.rs"]
        );
        let content = sorted_paths(&result.hits[split..]);
        assert_eq!(content, vec!["note.txt", "readme.md"]);
        assert!(!result.hits[split..]
            .iter()
            .any(|hit| hit.path == "src/note.rs"));
    }

    #[test]
    fn names_only_uses_ripgrep_when_it_is_installed() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("a(b).txt"), "nope\n").unwrap();
        fs::write(root.path().join("-hidden.txt"), "nope\n").unwrap();
        fs::write(root.path().join("other.txt"), "a(b) -hidden\n").unwrap();
        let options = SearchOptions {
            names: true,
            ..SearchOptions::default()
        };
        let paren = search_workspace(root.path(), "(", &options).unwrap();
        assert_eq!(paren.hits.len(), 1);
        assert_eq!(paren.hits[0].path, "a(b).txt");
        assert_eq!(paren.hits[0].line, 0);
        assert_eq!(paren.hits[0].text, "");
        let dashed = search_workspace(root.path(), "-hidden", &options).unwrap();
        assert_eq!(dashed.hits.len(), 1);
        assert_eq!(dashed.hits[0].path, "-hidden.txt");
        if rg_installed() {
            assert_eq!(paren.backend, "rg");
            assert_eq!(dashed.backend, "rg");
        } else {
            assert_eq!(paren.backend, "walk");
            assert_eq!(dashed.backend, "walk");
        }
    }

    #[test]
    fn content_search_keeps_name_hits_ahead_of_line_hits() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("src")).unwrap();
        fs::write(root.path().join("note.txt"), "see note\n").unwrap();
        fs::write(root.path().join("readme.md"), "a note here\n").unwrap();
        fs::write(root.path().join("src").join("note.rs"), "nope\n").unwrap();
        let result = search_workspace(root.path(), "note", &SearchOptions::default()).unwrap();
        let split = result.hits.iter().position(|hit| hit.line > 0).unwrap();
        assert!(result.hits[..split].iter().all(|hit| hit.line == 0));
        assert!(result.hits[split..].iter().all(|hit| hit.line > 0));
        assert!(sorted_paths(&result.hits[..split]).contains(&"note.txt"));
        if rg_installed() {
            assert_eq!(result.backend, "rg");
        } else {
            assert_eq!(result.backend, "walk");
        }
    }

    #[test]
    fn regex_without_ripgrep_is_an_error() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("note.txt"), "foo\n").unwrap();
        let error = search_by_walk(
            root.path(),
            "fo+",
            &SearchOptions {
                regex: true,
                ..SearchOptions::default()
            },
        )
        .unwrap_err();
        assert_eq!(error, REGEX_NEEDS_RIPGREP);
    }

    #[test]
    fn a_parenthesis_stays_literal_and_a_dash_is_not_a_flag() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("note.txt"), "call(\nkeep -hidden\n").unwrap();
        let literal = search_workspace(root.path(), "(", &SearchOptions::default()).unwrap();
        assert_eq!(literal.hits.len(), 1);
        let dashed = search_workspace(root.path(), "-hidden", &SearchOptions::default()).unwrap();
        assert_eq!(dashed.hits.len(), 1);
        if rg_installed() {
            assert_eq!(literal.backend, "rg");
            assert_eq!(dashed.backend, "rg");
            let sensitive = search_workspace(
                root.path(),
                "call",
                &SearchOptions {
                    case_sensitive: true,
                    ..SearchOptions::default()
                },
            )
            .unwrap();
            assert_eq!(sensitive.backend, "rg");
            assert_eq!(sensitive.hits.len(), 1);
            let regex = search_workspace(
                root.path(),
                r"call\(",
                &SearchOptions {
                    regex: true,
                    ..SearchOptions::default()
                },
            )
            .unwrap();
            assert_eq!(regex.backend, "rg");
            assert_eq!(regex.hits.len(), 1);
            let invalid = search_workspace(
                root.path(),
                "(",
                &SearchOptions {
                    regex: true,
                    ..SearchOptions::default()
                },
            )
            .unwrap_err();
            assert_eq!(invalid, INVALID_REGEX);
        } else {
            let error = search_workspace(
                root.path(),
                "fo+",
                &SearchOptions {
                    regex: true,
                    ..SearchOptions::default()
                },
            )
            .unwrap_err();
            assert_eq!(error, REGEX_NEEDS_RIPGREP);
        }
    }
}
