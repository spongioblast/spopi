// ABOUTME: Creates, renames, and trash-deletes files inside a workspace.
// ABOUTME: Paths go through safe_join; the project root and .git stay put.

use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use super::{safe_join, FileEntry, FileKind, HostDataError, HostDataPlane};

impl HostDataPlane {
    pub fn create_entry(
        &self,
        workspace_id: &str,
        relative_path: &str,
        kind: FileKind,
    ) -> Result<FileEntry, HostDataError> {
        let root = self.workspace_root(workspace_id)?;
        let (_parent, dest, shown) = resolve_new(&root, relative_path)?;
        if dest_exists(&dest)? {
            return Err(HostDataError::AlreadyExists);
        }
        match kind {
            FileKind::File => {
                fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&dest)
                    .map_err(io_error)?;
            }
            FileKind::Directory => {
                fs::create_dir(&dest).map_err(io_error)?;
            }
        }
        let name = dest
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| shown.clone());
        let size = if kind == FileKind::File {
            fs::metadata(&dest).ok().map(|meta| meta.len())
        } else {
            None
        };
        Ok(FileEntry {
            name,
            relative_path: shown,
            kind,
            size,
        })
    }

    pub fn rename_entry(
        &self,
        workspace_id: &str,
        from: &str,
        to: &str,
    ) -> Result<(String, String), HostDataError> {
        let (root, from_path, from_shown) = self.resolve_existing(workspace_id, from)?;
        let to_shown = normalized_parts(to)?.join("/");
        if to_shown == from_shown {
            return Ok((from_shown, to_shown));
        }
        let (parent, dest, shown) = resolve_new(&root, to)?;
        if from_path.is_dir() && parent.starts_with(&from_path) {
            return Err(HostDataError::InvalidRelativePath);
        }
        match dest_state(&from_path, &dest)? {
            Dest::Identical => Ok((from_shown, shown)),
            Dest::Occupied => Err(HostDataError::AlreadyExists),
            Dest::CaseChange => {
                // A case-insensitive volume treats `a.txt` and `A.txt` as one file,
                // and a direct rename keeps the old spelling.
                case_rename(&from_path, &dest)?;
                Ok((from_shown, shown))
            }
            Dest::Free => {
                fs::rename(&from_path, &dest).map_err(io_error)?;
                Ok((from_shown, shown))
            }
        }
    }

    pub fn delete_entry(
        &self,
        workspace_id: &str,
        relative_path: &str,
    ) -> Result<String, HostDataError> {
        let (_root, path, shown) = self.resolve_existing(workspace_id, relative_path)?;
        // A trash failure must leave the file in place. There is no unlink fallback.
        trash::delete(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
        Ok(shown)
    }

    fn resolve_existing(
        &self,
        workspace_id: &str,
        relative: &str,
    ) -> Result<(PathBuf, PathBuf, String), HostDataError> {
        let root = self.workspace_root(workspace_id)?;
        let shown = normalized_parts(relative)?.join("/");
        let path = safe_join(&root, &shown)?;
        if path == root {
            return Err(HostDataError::WorkspaceRoot);
        }
        if !path.starts_with(&root) {
            return Err(HostDataError::OutsideWorkspace);
        }
        if under_git(&root, &path) {
            return Err(HostDataError::ProtectedPath);
        }
        Ok((root, path, shown))
    }
}

fn resolve_new(root: &Path, relative: &str) -> Result<(PathBuf, PathBuf, String), HostDataError> {
    let parts = normalized_parts(relative)?;
    let shown = parts.join("/");
    let (name, parent_parts) = parts.split_last().ok_or(HostDataError::WorkspaceRoot)?;
    let parent = if parent_parts.is_empty() {
        root.to_path_buf()
    } else {
        let parent = safe_join(root, &parent_parts.join("/"))?;
        if parent != root && !parent.starts_with(root) {
            return Err(HostDataError::OutsideWorkspace);
        }
        if under_git(root, &parent) {
            return Err(HostDataError::ProtectedPath);
        }
        if !parent.is_dir() {
            return Err(HostDataError::NotDirectory);
        }
        parent
    };
    let dest = parent.join(name);
    if !dest.starts_with(root) {
        return Err(HostDataError::OutsideWorkspace);
    }
    Ok((parent, dest, shown))
}

/// `\` is never a separator here: a name that contains one is refused.
/// `/` separates existing parent directories from the new name.
fn normalized_parts(relative: &str) -> Result<Vec<String>, HostDataError> {
    if relative.contains('\0') {
        return Err(HostDataError::InvalidRelativePath);
    }
    if relative.contains('\\') {
        return Err(HostDataError::InvalidName);
    }
    let trimmed = relative.trim();
    if trimmed.is_empty() || trimmed == "." {
        return Err(HostDataError::WorkspaceRoot);
    }
    let path = Path::new(trimmed);
    if path.is_absolute() || trimmed.starts_with('/') {
        return Err(HostDataError::InvalidRelativePath);
    }
    let mut parts = Vec::new();
    for part in trimmed.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(HostDataError::InvalidRelativePath);
        }
        if part.eq_ignore_ascii_case(".git") {
            return Err(HostDataError::ProtectedPath);
        }
        if part.contains('/') || part.contains('\\') || part.contains(':') {
            return Err(HostDataError::InvalidName);
        }
        parts.push(part.to_string());
    }
    if parts.is_empty() {
        return Err(HostDataError::WorkspaceRoot);
    }
    Ok(parts)
}

fn under_git(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    relative.components().any(|component| match component {
        Component::Normal(name) => os_eq_ignore_ascii(name, ".git"),
        _ => false,
    })
}

fn os_eq_ignore_ascii(name: &OsStr, expected: &str) -> bool {
    name.to_string_lossy().eq_ignore_ascii_case(expected)
}

fn dest_exists(path: &Path) -> Result<bool, HostDataError> {
    match fs::metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(HostDataError::Io(error.to_string())),
    }
}

enum Dest {
    Free,
    Identical,
    CaseChange,
    Occupied,
}

fn dest_state(from: &Path, to: &Path) -> Result<Dest, HostDataError> {
    if !dest_exists(to)? {
        return Ok(Dest::Free);
    }
    if !same_file(from, to) {
        return Ok(Dest::Occupied);
    }
    if from.file_name() == to.file_name() {
        Ok(Dest::Identical)
    } else {
        Ok(Dest::CaseChange)
    }
}

fn same_file(left: &Path, right: &Path) -> bool {
    let (Ok(left_canon), Ok(right_canon)) = (
        super::paths::canonical_path(left),
        super::paths::canonical_path(right),
    ) else {
        return false;
    };
    if left_canon == right_canon {
        return true;
    }
    // `canonicalize` can keep the spelling we passed in. On Windows that
    // spelling still names the one file when only the case differs.
    cfg!(windows)
        && left_canon
            .to_string_lossy()
            .eq_ignore_ascii_case(&right_canon.to_string_lossy())
}

fn case_rename(from: &Path, to: &Path) -> Result<(), HostDataError> {
    let parent = to.parent().ok_or_else(|| {
        HostDataError::Io("rename destination has no parent directory".to_string())
    })?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| HostDataError::Io(error.to_string()))?
        .as_nanos();
    let temp = parent.join(format!(".spopi-case-{nanos}"));
    fs::rename(from, &temp).map_err(io_error)?;
    if let Err(error) = fs::rename(&temp, to) {
        let _ = fs::rename(&temp, from);
        return Err(HostDataError::Io(error.to_string()));
    }
    Ok(())
}

fn io_error(error: std::io::Error) -> HostDataError {
    if error.kind() == std::io::ErrorKind::AlreadyExists {
        HostDataError::AlreadyExists
    } else {
        HostDataError::Io(error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn workspace() -> (tempfile::TempDir, HostDataPlane) {
        let dir = tempfile::tempdir().unwrap();
        let data =
            HostDataPlane::new(HashMap::from([("ws".into(), dir.path().to_path_buf())])).unwrap();
        (dir, data)
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut found = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        found.sort();
        found
    }

    #[test]
    fn create_file_and_directory() {
        let (_dir, data) = workspace();
        let file = data.create_entry("ws", "note.txt", FileKind::File).unwrap();
        assert_eq!(file.relative_path, "note.txt");
        assert_eq!(file.kind, FileKind::File);
        assert_eq!(file.size, Some(0));
        let folder = data.create_entry("ws", "src", FileKind::Directory).unwrap();
        assert_eq!(folder.kind, FileKind::Directory);
        let nested = data
            .create_entry("ws", "src/app.js", FileKind::File)
            .unwrap();
        assert_eq!(nested.relative_path, "src/app.js");
        assert!(data
            .workspace_root("ws")
            .unwrap()
            .join("src/app.js")
            .is_file());
    }

    #[test]
    fn create_allows_dotfiles_that_are_not_git() {
        let (_dir, data) = workspace();
        data.create_entry("ws", ".gitignore", FileKind::File)
            .unwrap();
        assert!(data
            .workspace_root("ws")
            .unwrap()
            .join(".gitignore")
            .is_file());
    }

    #[test]
    fn create_refuses_root_escape_git_and_existing() {
        let (dir, data) = workspace();
        let root = data.workspace_root("ws").unwrap();
        fs::write(dir.path().join("secret.txt"), "secret").unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/config"), "x").unwrap();
        fs::write(root.join("note.txt"), "keep").unwrap();

        assert_eq!(
            data.create_entry("ws", "", FileKind::File),
            Err(HostDataError::WorkspaceRoot)
        );
        assert_eq!(
            data.create_entry("ws", ".", FileKind::Directory),
            Err(HostDataError::WorkspaceRoot)
        );
        assert_eq!(
            data.create_entry("ws", "../secret.txt", FileKind::File),
            Err(HostDataError::InvalidRelativePath)
        );
        assert_eq!(
            data.create_entry("ws", r"bad\name.txt", FileKind::File),
            Err(HostDataError::InvalidName)
        );
        assert_eq!(
            data.create_entry("ws", ".git", FileKind::Directory),
            Err(HostDataError::ProtectedPath)
        );
        assert_eq!(
            data.create_entry("ws", ".GIT/hooks", FileKind::Directory),
            Err(HostDataError::ProtectedPath)
        );
        assert_eq!(
            data.create_entry("ws", "docs/.git/config", FileKind::File),
            Err(HostDataError::ProtectedPath)
        );
        assert_eq!(
            data.create_entry("ws", "note.txt", FileKind::File),
            Err(HostDataError::AlreadyExists)
        );
        assert_eq!(fs::read_to_string(root.join("note.txt")).unwrap(), "keep");
        assert_eq!(
            fs::read_to_string(dir.path().join("secret.txt")).unwrap(),
            "secret"
        );
        assert_eq!(
            data.create_entry("missing", "a.txt", FileKind::File),
            Err(HostDataError::UnknownWorkspace)
        );
    }

    #[test]
    fn rename_moves_and_refuses_root_escape_git_and_existing() {
        let (dir, data) = workspace();
        let root = data.workspace_root("ws").unwrap();
        fs::write(root.join("a.txt"), "alpha").unwrap();
        fs::write(root.join("b.txt"), "beta").unwrap();
        fs::create_dir_all(root.join("sub/inner")).unwrap();
        fs::write(root.join("sub/keep.txt"), "child").unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/config"), "git").unwrap();
        fs::write(dir.path().join("secret.txt"), "secret").unwrap();

        let (from, to) = data.rename_entry("ws", "a.txt", "sub/a.txt").unwrap();
        assert_eq!(from, "a.txt");
        assert_eq!(to, "sub/a.txt");
        assert_eq!(fs::read_to_string(root.join("sub/a.txt")).unwrap(), "alpha");
        assert!(!root.join("a.txt").exists());

        assert_eq!(
            data.rename_entry("ws", "b.txt", "b.txt").unwrap(),
            ("b.txt".into(), "b.txt".into())
        );
        assert_eq!(
            data.rename_entry("ws", "b.txt", "sub/a.txt"),
            Err(HostDataError::AlreadyExists)
        );
        assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "beta");
        assert_eq!(
            data.rename_entry("ws", "b.txt", "../secret.txt"),
            Err(HostDataError::InvalidRelativePath)
        );
        assert_eq!(
            data.rename_entry("ws", "b.txt", ""),
            Err(HostDataError::WorkspaceRoot)
        );
        assert_eq!(
            data.rename_entry("ws", ".", "gone"),
            Err(HostDataError::WorkspaceRoot)
        );
        assert_eq!(
            data.rename_entry("ws", "b.txt", r"bad\name.txt"),
            Err(HostDataError::InvalidName)
        );
        assert_eq!(
            data.rename_entry("ws", "b.txt", ".git/b.txt"),
            Err(HostDataError::ProtectedPath)
        );
        assert_eq!(
            data.rename_entry("ws", ".git/config", "config"),
            Err(HostDataError::ProtectedPath)
        );
        assert_eq!(
            data.rename_entry("ws", "sub", "sub/inner/sub"),
            Err(HostDataError::InvalidRelativePath)
        );
        assert!(root.join("sub/keep.txt").is_file());
        let (from, to) = data.rename_entry("ws", "sub", "renamed").unwrap();
        assert_eq!((from, to), ("sub".into(), "renamed".into()));
        assert_eq!(
            fs::read_to_string(root.join("renamed/keep.txt")).unwrap(),
            "child"
        );
        assert!(!root.join("sub").exists());
    }

    #[test]
    fn rename_changes_only_the_letter_case() {
        let (_dir, data) = workspace();
        let root = data.workspace_root("ws").unwrap();
        fs::write(root.join("a.txt"), "case").unwrap();
        let (_from, to) = data.rename_entry("ws", "a.txt", "A.txt").unwrap();
        assert_eq!(to, "A.txt");
        let found = names(&root);
        assert!(found.iter().any(|name| name == "A.txt"), "{found:?}");
        assert!(!found.iter().any(|name| name == "a.txt"), "{found:?}");
        assert_eq!(fs::read_to_string(root.join("A.txt")).unwrap(), "case");
    }

    #[test]
    fn delete_moves_file_and_directory_out_of_the_workspace() {
        let (_dir, data) = workspace();
        let root = data.workspace_root("ws").unwrap();
        fs::write(root.join("gone.txt"), "bye").unwrap();
        fs::create_dir_all(root.join("dir")).unwrap();
        fs::write(root.join("dir/child.txt"), "bye").unwrap();
        assert_eq!(data.delete_entry("ws", "gone.txt").unwrap(), "gone.txt");
        assert!(!root.join("gone.txt").exists());
        assert_eq!(data.delete_entry("ws", "dir").unwrap(), "dir");
        assert!(!root.join("dir").exists());
    }

    #[test]
    fn delete_refuses_root_escape_and_git() {
        let (dir, data) = workspace();
        let root = data.workspace_root("ws").unwrap();
        fs::write(dir.path().join("secret.txt"), "secret").unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/config"), "keep").unwrap();
        assert_eq!(
            data.delete_entry("ws", ""),
            Err(HostDataError::WorkspaceRoot)
        );
        assert_eq!(
            data.delete_entry("ws", "."),
            Err(HostDataError::WorkspaceRoot)
        );
        assert_eq!(
            data.delete_entry("ws", "../secret.txt"),
            Err(HostDataError::InvalidRelativePath)
        );
        assert_eq!(
            data.delete_entry("ws", ".git/config"),
            Err(HostDataError::ProtectedPath)
        );
        assert_eq!(
            data.delete_entry("ws", ".git"),
            Err(HostDataError::ProtectedPath)
        );
        assert_eq!(
            fs::read_to_string(root.join(".git/config")).unwrap(),
            "keep"
        );
        assert_eq!(
            fs::read_to_string(dir.path().join("secret.txt")).unwrap(),
            "secret"
        );
    }
}
