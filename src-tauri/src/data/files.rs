// ABOUTME: Reads and writes workspace files inside the registered root.
// ABOUTME: Paths that escape the workspace are rejected.
use super::*;
use std::path::Path;

/// A character cut off by the read limit stays valid text. Any other invalid
/// UTF-8 is lossy, so a save cannot write the replacement character back.
pub(crate) fn decode_preview_text(bytes: &[u8], truncated: bool) -> (String, bool) {
    match std::str::from_utf8(bytes) {
        Ok(text) => (text.to_owned(), false),
        Err(error) if truncated && error.error_len().is_none() => {
            let end = error.valid_up_to();
            match std::str::from_utf8(&bytes[..end]) {
                Ok(text) => (text.to_owned(), false),
                Err(_) => (String::from_utf8_lossy(bytes).into_owned(), true),
            }
        }
        Err(_) => (String::from_utf8_lossy(bytes).into_owned(), true),
    }
}

impl HostDataPlane {
    pub fn list_files(
        &self,
        workspace_id: &str,
        relative_path: &str,
        show_hidden: bool,
    ) -> Result<Vec<FileEntry>, HostDataError> {
        let root = self.workspace_root(workspace_id)?;
        let root = root.as_path();
        let requested = safe_join(root, relative_path)?;
        if !requested.is_dir() {
            return Err(HostDataError::NotDirectory);
        }
        let mut entries = std::fs::read_dir(&requested)
            .map_err(|error| HostDataError::Io(error.to_string()))?
            .filter_map(Result::ok)
            // Dotfiles stay hidden unless the caller explicitly opts in via
            // the File panel's show-hidden toggle (same default as Pi TUI).
            .filter(|entry| show_hidden || !entry.file_name().to_string_lossy().starts_with('.'))
            .filter_map(|entry| {
                let file_type = entry.file_type().ok()?;
                let kind = if file_type.is_dir() {
                    FileKind::Directory
                } else if file_type.is_file() {
                    FileKind::File
                } else {
                    return None;
                };
                // Read size cheaply via the already-open DirEntry metadata.
                let size = if kind == FileKind::File {
                    entry.metadata().ok().map(|m| m.len())
                } else {
                    None
                };
                let path = entry.path();
                let relative = path.strip_prefix(root).ok()?;
                Some(FileEntry {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    relative_path: relative.to_string_lossy().replace('\\', "/"),
                    kind,
                    size,
                })
            })
            .collect::<Vec<_>>();
        entries.sort_by(|left, right| {
            let left_directory = left.kind == FileKind::Directory;
            let right_directory = right.kind == FileKind::Directory;
            right_directory
                .cmp(&left_directory)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });
        Ok(entries)
    }

    pub fn search_file_mentions(
        &self,
        workspace_id: &str,
        query: &str,
    ) -> Result<FileMentionSearchResult, HostDataError> {
        let root = self.workspace_root(workspace_id)?;
        if !query.starts_with('@') || query.contains('\0') {
            return Err(HostDataError::InvalidMentionQuery);
        }
        let raw = query.strip_prefix('@').unwrap_or_default();
        let (is_quoted, body) = if let Some(rest) = raw.strip_prefix('"') {
            (true, rest.strip_suffix('"').unwrap_or(rest))
        } else {
            (false, raw)
        };
        let normalized = body.replace('\\', "/");
        if normalized.starts_with('/') || normalized.split('/').any(|part| part == "..") {
            return Err(HostDataError::InvalidMentionQuery);
        }
        let (display_base, fuzzy) = match normalized.rsplit_once('/') {
            Some((base, fuzzy)) => (format!("{base}/"), fuzzy.to_owned()),
            None => (String::new(), normalized.clone()),
        };
        if normalized
            .split('/')
            .filter(|part| !part.is_empty() && *part != ".")
            .any(is_ignored_mention_dir)
        {
            return Ok(FileMentionSearchResult {
                items: Vec::new(),
                truncated: false,
            });
        }
        let base_dir = match safe_join(&root, &display_base) {
            Ok(path) => path,
            Err(HostDataError::Io(_)) | Err(HostDataError::NotDirectory) => {
                return Ok(FileMentionSearchResult {
                    items: Vec::new(),
                    truncated: false,
                });
            }
            Err(error) => return Err(error),
        };
        let mut walk = FileMentionWalk::new(root.as_path(), fuzzy.to_lowercase(), is_quoted);
        walk.collect(&base_dir, &display_base)?;
        walk.collected.sort_by(|left, right| {
            right
                .0
                .cmp(&left.0)
                .then_with(|| left.1.description.cmp(&right.1.description))
        });
        Ok(FileMentionSearchResult {
            items: walk
                .collected
                .into_iter()
                .take(20)
                .map(|(_, item)| item)
                .collect(),
            truncated: walk.truncated,
        })
    }

    pub fn read_file_content(
        &self,
        workspace_id: &str,
        relative_path: &str,
    ) -> Result<FileContent, HostDataError> {
        let root = self.workspace_root(workspace_id)?;
        let path = safe_join(&root, relative_path)?;
        let metadata =
            std::fs::metadata(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        if !metadata.is_file() {
            return Err(HostDataError::NotFile);
        }

        let mut file =
            std::fs::File::open(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        let mut prefix = [0_u8; BINARY_PREFIX_BYTES];
        let prefix_len = file
            .read(&mut prefix)
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        let classification = classify_preview_file(&path, &prefix[..prefix_len]);
        let mtime_ms = file_mtime_ms(&metadata)?;

        if matches!(
            classification.kind,
            PreviewFileKind::Image | PreviewFileKind::Pdf
        ) {
            return Ok(FileContent {
                path: relative_path.to_owned(),
                content: String::new(),
                size: metadata.len(),
                mtime_ms,
                mime_type: classification.mime_type.to_owned(),
                is_binary: false,
                truncated: false,
                editable: false,
                lossy: false,
            });
        }

        if classification.kind != PreviewFileKind::Text {
            return Ok(FileContent {
                path: relative_path.to_owned(),
                content: String::new(),
                size: metadata.len(),
                mtime_ms,
                mime_type: classification.mime_type.to_owned(),
                is_binary: true,
                truncated: false,
                editable: false,
                lossy: false,
            });
        }

        let read_len = metadata.len().min(TEXT_READ_LIMIT as u64) as usize;
        let mut file =
            std::fs::File::open(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        let mut buf = vec![0_u8; read_len];
        let bytes_read = file
            .read(&mut buf)
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        buf.truncate(bytes_read);
        let truncated = metadata.len() > TEXT_READ_LIMIT as u64;
        let (content, lossy) = decode_preview_text(&buf, truncated);
        let is_binary = is_binary_by_prefix(&buf);
        Ok(FileContent {
            path: relative_path.to_owned(),
            content,
            size: metadata.len(),
            mtime_ms,
            mime_type: classification.mime_type.to_owned(),
            is_binary,
            truncated,
            editable: !lossy
                && classification.editable
                && !is_binary
                && metadata.len() <= EDIT_SIZE_LIMIT as u64,
            lossy,
        })
    }

    pub fn stat_file(
        &self,
        workspace_id: &str,
        relative_path: &str,
    ) -> Result<FileStat, HostDataError> {
        let root = self.workspace_root(workspace_id)?;
        let path = safe_join(&root, relative_path)?;
        let metadata =
            std::fs::metadata(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        if !metadata.is_file() {
            return Err(HostDataError::NotFile);
        }
        Ok(FileStat {
            size: metadata.len(),
            mtime_ms: file_mtime_ms(&metadata)?,
        })
    }

    pub fn read_convertible_file(
        &self,
        workspace_id: &str,
        relative_path: &str,
    ) -> Result<Option<ConvertibleFile>, HostDataError> {
        let suffix = preview_extension(Path::new(relative_path));
        if !is_convertible_suffix(&suffix) {
            return Ok(None);
        }
        let root = self.workspace_root(workspace_id)?;
        let path = safe_join(&root, relative_path)?;
        let metadata =
            std::fs::metadata(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        if !metadata.is_file() {
            return Err(HostDataError::NotFile);
        }
        if metadata.len() > INPUT_BYTE_CAP {
            return Ok(Some(ConvertibleFile {
                path: relative_path.to_owned(),
                bytes: Vec::new(),
                suffix,
                size: metadata.len(),
                mtime_ms: file_mtime_ms(&metadata)?,
                mime_type: "application/octet-stream".into(),
            }));
        }
        let file =
            std::fs::File::open(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        file.take(INPUT_BYTE_CAP + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        Ok(Some(ConvertibleFile {
            path: relative_path.to_owned(),
            bytes,
            suffix,
            size: metadata.len(),
            mtime_ms: file_mtime_ms(&metadata)?,
            mime_type: "application/octet-stream".into(),
        }))
    }

    pub fn raw_file_content(
        &self,
        workspace_id: &str,
        relative_path: &str,
    ) -> Result<RawFileContent, HostDataError> {
        let root = self.workspace_root(workspace_id)?;
        let path = safe_join(&root, relative_path)?;
        let metadata =
            std::fs::metadata(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        if !metadata.is_file() {
            return Err(HostDataError::NotFile);
        }
        let mut file =
            std::fs::File::open(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        let mut prefix = [0_u8; BINARY_PREFIX_BYTES];
        let prefix_len = file
            .read(&mut prefix)
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        let classification = classify_preview_file(&path, &prefix[..prefix_len]);
        if !matches!(
            classification.kind,
            PreviewFileKind::Image | PreviewFileKind::Pdf
        ) {
            return Err(HostDataError::NotFile);
        }
        let bytes = std::fs::read(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        Ok(RawFileContent {
            bytes,
            mime_type: classification.mime_type.to_owned(),
            size: metadata.len(),
        })
    }

    pub fn write_file_content(
        &self,
        workspace_id: &str,
        relative_path: &str,
        content: &str,
        expected_mtime_ms: f64,
        force: bool,
    ) -> Result<WriteFileResult, HostDataError> {
        if content.len() > EDIT_SIZE_LIMIT {
            return Ok(WriteFileResult::Invalid);
        }
        let root = self.workspace_root(workspace_id)?;
        let path = safe_join(&root, relative_path)?;
        let metadata =
            std::fs::metadata(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        if !metadata.is_file() || metadata.len() > EDIT_SIZE_LIMIT as u64 {
            return Ok(WriteFileResult::Invalid);
        }
        let mut file =
            std::fs::File::open(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        let mut prefix = [0_u8; BINARY_PREFIX_BYTES];
        let prefix_len = file
            .read(&mut prefix)
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        if classify_preview_file(&path, &prefix[..prefix_len]).kind != PreviewFileKind::Text {
            return Ok(WriteFileResult::Invalid);
        }
        let current_mtime_ms = file_mtime_ms(&metadata)?;
        if !force && (current_mtime_ms - expected_mtime_ms).abs() > 1.0 {
            return Ok(WriteFileResult::Conflict);
        }
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&path)
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        file.write_all(content.as_bytes())
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        file.sync_all()
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        let metadata = file
            .metadata()
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        Ok(WriteFileResult::Saved {
            size: metadata.len(),
            mtime_ms: file_mtime_ms(&metadata)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::super::{HostDataPlane, TEXT_READ_LIMIT};
    use super::decode_preview_text;

    fn isolated(label: &str) -> (std::path::PathBuf, HostDataPlane, std::path::PathBuf) {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("spopi-utf8-{label}-{nonce}"));
        let workspace = temp.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        let data =
            HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace.clone())])).unwrap();
        (temp, data, workspace)
    }

    #[test]
    fn a_split_character_at_the_read_limit_stays_text() {
        let (text, lossy) = decode_preview_text(&[b'a', 0xC3], true);
        assert!(!lossy);
        assert_eq!(text, "a");
        let (_text, lossy) = decode_preview_text(&[0xC3], false);
        assert!(lossy);
    }

    #[test]
    fn latin1_text_is_shown_read_only() {
        let (temp, data, workspace) = isolated("latin1");
        fs::write(workspace.join("cafe.txt"), [b'c', b'a', b'f', 0xE9]).unwrap();
        fs::write(workspace.join("ok.txt"), "hello\n").unwrap();

        let latin1 = data.read_file_content("workspace-a", "cafe.txt").unwrap();
        assert!(latin1.lossy);
        assert!(!latin1.editable);
        assert!(!latin1.truncated);
        assert!(latin1.content.contains('\u{FFFD}'));

        let utf8 = data.read_file_content("workspace-a", "ok.txt").unwrap();
        assert!(!utf8.lossy);
        assert!(utf8.editable);
        assert_eq!(utf8.content, "hello\n");
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn utf8_cut_mid_character_at_the_read_limit_is_not_lossy() {
        let (temp, data, workspace) = isolated("cut");
        let limit = TEXT_READ_LIMIT;
        let mut cut = vec![b'a'; limit + 1];
        cut[limit - 1] = 0xC3;
        cut[limit] = 0xA9;
        let valid = vec![b'a'; limit + 1];
        fs::write(workspace.join("cut.txt"), &cut).unwrap();
        fs::write(workspace.join("valid.txt"), &valid).unwrap();

        let cut_read = data.read_file_content("workspace-a", "cut.txt").unwrap();
        let valid_read = data.read_file_content("workspace-a", "valid.txt").unwrap();
        assert!(!cut_read.lossy);
        assert!(!valid_read.lossy);
        assert_eq!(cut_read.editable, valid_read.editable);
        assert!(cut_read.truncated);
        assert!(!cut_read.content.contains('\u{FFFD}'));
        assert_eq!(cut_read.content.len(), limit - 1);
        fs::remove_dir_all(temp).unwrap();
    }
}
