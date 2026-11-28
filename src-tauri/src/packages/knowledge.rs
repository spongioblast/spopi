// ABOUTME: Names the packages whose setup or config file SPOPI knows.
// ABOUTME: Config reads and writes take a package name. The file text is never logged.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigKind {
    File,
    Settings,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigError {
    Unknown,
    NoFile,
    NoHome,
    NoAgent,
    InvalidJson(String),
    Io(String),
}

impl std::fmt::Display for ConfigError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unknown => write!(formatter, "unknown package"),
            Self::NoFile => write!(formatter, "no config file"),
            Self::NoHome => write!(formatter, "home folder was not found"),
            Self::NoAgent => write!(formatter, "agent folder was not found"),
            Self::InvalidJson(message) | Self::Io(message) => write!(formatter, "{message}"),
        }
    }
}

struct KnownPackage {
    name: &'static str,
    guided: bool,
    kind: ConfigKind,
    /// Path pieces under the Pi agent folder, or under the home folder for `home`.
    relative: &'static [&'static str],
    home: bool,
}

const KNOWN: &[KnownPackage] = &[
    KnownPackage {
        name: "pi-web-access",
        guided: false,
        kind: ConfigKind::File,
        relative: &["web-search.json"],
        home: false,
    },
    KnownPackage {
        name: "pi-subagents",
        guided: false,
        kind: ConfigKind::File,
        relative: &["extensions", "subagent", "config.json"],
        home: false,
    },
    KnownPackage {
        name: "@juicesharp/rpiv-ask-user-question",
        guided: false,
        kind: ConfigKind::File,
        relative: &[".config", "rpiv-ask-user-question", "config.json"],
        home: true,
    },
    KnownPackage {
        name: "surf-cli",
        guided: true,
        kind: ConfigKind::File,
        relative: &["surf.json"],
        home: true,
    },
    KnownPackage {
        name: "pi-workspace-history",
        guided: false,
        kind: ConfigKind::Settings,
        relative: &[],
        home: false,
    },
];

pub struct ConfigRead {
    pub path: String,
    pub content: String,
    pub missing: bool,
}

pub fn normalize_package_name(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix("npm:")
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

pub fn guided_setup(name: &str) -> bool {
    lookup(name).is_some_and(|known| known.guided)
}

pub fn config_kind(name: &str) -> Option<ConfigKind> {
    lookup(name).map(|known| known.kind)
}

fn lookup(name: &str) -> Option<&'static KnownPackage> {
    let name = normalize_package_name(name);
    KNOWN.iter().find(|known| known.name == name)
}

pub fn resolve_config_file(
    name: &str,
    agent_dir: Option<&Path>,
    home: Option<&Path>,
) -> Result<PathBuf, ConfigError> {
    let known = lookup(name).ok_or(ConfigError::Unknown)?;
    if known.kind != ConfigKind::File {
        return Err(ConfigError::NoFile);
    }
    let root = if known.home {
        home.ok_or(ConfigError::NoHome)?
    } else {
        agent_dir.ok_or(ConfigError::NoAgent)?
    };
    Ok(known
        .relative
        .iter()
        .fold(root.to_path_buf(), |path, part| path.join(part)))
}

pub fn read_named(
    name: &str,
    agent_dir: Option<&Path>,
    home: Option<&Path>,
) -> Result<ConfigRead, ConfigError> {
    let path = resolve_config_file(name, agent_dir, home)?;
    read_config_at(&path)
}

pub fn write_named(
    name: &str,
    content: &str,
    agent_dir: Option<&Path>,
    home: Option<&Path>,
) -> Result<(), ConfigError> {
    let path = resolve_config_file(name, agent_dir, home)?;
    write_config_at(&path, content)
}

fn read_config_at(path: &Path) -> Result<ConfigRead, ConfigError> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(ConfigRead {
            path: path.display().to_string(),
            content,
            missing: false,
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(ConfigRead {
            path: path.display().to_string(),
            content: String::new(),
            missing: true,
        }),
        Err(error) => Err(ConfigError::Io(format!(
            "Cannot read {}: {error}",
            path.display()
        ))),
    }
}

fn write_config_at(path: &Path, content: &str) -> Result<(), ConfigError> {
    serde_json::from_str::<Value>(content)
        .map_err(|error| ConfigError::InvalidJson(format!("Invalid JSON: {error}")))?;
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty());
    let Some(parent) = parent else {
        return Err(ConfigError::Io(format!(
            "JSON path has no parent: {}",
            path.display()
        )));
    };
    fs::create_dir_all(parent).map_err(|error| {
        ConfigError::Io(format!(
            "Cannot create directory {}: {error}",
            parent.display()
        ))
    })?;
    let temporary = parent.join(format!(".spopi-pkg-{}.tmp", uuid::Uuid::new_v4().simple()));
    let write_result = (|| {
        let mut file = fs::File::create(&temporary)
            .map_err(|error| ConfigError::Io(format!("Cannot create temporary file: {error}")))?;
        file.write_all(content.as_bytes())
            .map_err(|error| ConfigError::Io(format!("Cannot write temporary file: {error}")))?;
        file.sync_all()
            .map_err(|error| ConfigError::Io(format!("Cannot sync temporary file: {error}")))?;
        fs::rename(&temporary, path).map_err(|error| {
            ConfigError::Io(format!("Cannot replace {}: {error}", path.display()))
        })?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    write_result
}

/// Adds guided setup, the known config file, and docs links onto one listed package.
pub fn annotate_listed_package(value: &mut Value) {
    let installed = value
        .get("installedPath")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let name = listed_name(value);
    let Some(object) = value.as_object_mut() else {
        return;
    };
    if guided_setup(&name) {
        object.insert("guidedSetup".into(), Value::Bool(true));
    }
    match config_kind(&name) {
        Some(ConfigKind::Settings) => {
            object.insert("configKind".into(), Value::String("settings".into()));
        }
        Some(ConfigKind::File) => {
            let agent = crate::pi::binary::pi_agent_dir();
            let home = dirs::home_dir();
            if let Ok(path) = resolve_config_file(&name, agent.as_deref(), home.as_deref()) {
                object.insert("configKind".into(), Value::String("file".into()));
                object.insert(
                    "configPath".into(),
                    Value::String(path.display().to_string()),
                );
            }
        }
        None => {}
    }
    if let Some(path) = installed.as_deref() {
        let (homepage, repository) = docs_from_package_json(path);
        if let Some(homepage) = homepage {
            object.insert("homepage".into(), Value::String(homepage));
        }
        if let Some(repository) = repository {
            object.insert("repository".into(), Value::String(repository));
        }
    }
}

fn listed_name(value: &Value) -> String {
    let raw = value
        .get("packageName")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .or_else(|| value.get("source").and_then(Value::as_str))
        .unwrap_or("");
    normalize_package_name(raw)
}

fn docs_from_package_json(installed_path: &str) -> (Option<String>, Option<String>) {
    let path = Path::new(installed_path);
    let package_json = if path.is_dir() {
        path.join("package.json")
    } else {
        path.parent().unwrap_or(path).join("package.json")
    };
    let Ok(text) = fs::read_to_string(package_json) else {
        return (None, None);
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&text) else {
        return (None, None);
    };
    let homepage = parsed
        .get("homepage")
        .and_then(Value::as_str)
        .map(clean_url)
        .filter(|url| !url.is_empty());
    let repository = match parsed.get("repository") {
        Some(Value::String(url)) => Some(clean_url(url)),
        Some(Value::Object(object)) => object.get("url").and_then(Value::as_str).map(clean_url),
        _ => None,
    }
    .filter(|url| !url.is_empty());
    (homepage, repository)
}

fn clean_url(url: &str) -> String {
    let mut url = url.trim().to_string();
    if let Some(rest) = url.strip_prefix("git+") {
        url = rest.to_string();
    }
    if let Some(rest) = url.strip_prefix("git://") {
        url = format!("https://{rest}");
    }
    if let Some(rest) = url.strip_prefix("git@github.com:") {
        url = format!("https://github.com/{rest}");
    }
    if let Some(stripped) = url.strip_suffix(".git") {
        url = stripped.to_string();
    }
    url
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_roots() -> (PathBuf, PathBuf) {
        let home = std::env::temp_dir().join(format!(
            "spopi-pkg-config-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let agent = home.join("agent");
        fs::create_dir_all(&agent).unwrap();
        (agent, home)
    }

    #[test]
    fn the_table_names_setup_and_config_files() {
        assert!(guided_setup("npm:surf-cli"));
        assert!(!guided_setup("pi-web-access"));
        assert!(!guided_setup("not-a-package"));
        assert_eq!(
            config_kind("pi-workspace-history"),
            Some(ConfigKind::Settings)
        );
        assert_eq!(config_kind("pi-subagents"), Some(ConfigKind::File));
        assert_eq!(config_kind("missing"), None);

        let agent = Path::new("/agent");
        let home = Path::new("/home");
        assert_eq!(
            resolve_config_file("pi-web-access", Some(agent), Some(home)).unwrap(),
            agent.join("web-search.json")
        );
        assert_eq!(
            resolve_config_file("pi-subagents", Some(agent), Some(home)).unwrap(),
            agent
                .join("extensions")
                .join("subagent")
                .join("config.json")
        );
        assert_eq!(
            resolve_config_file(
                "@juicesharp/rpiv-ask-user-question",
                Some(agent),
                Some(home)
            )
            .unwrap(),
            home.join(".config")
                .join("rpiv-ask-user-question")
                .join("config.json")
        );
        assert_eq!(
            resolve_config_file("surf-cli", Some(agent), Some(home)).unwrap(),
            home.join("surf.json")
        );
        assert!(matches!(
            resolve_config_file("pi-workspace-history", Some(agent), Some(home)),
            Err(ConfigError::NoFile)
        ));
    }

    #[test]
    fn read_and_write_config_ops_refuse_an_unknown_name() {
        let (agent, home) = temp_roots();
        assert!(matches!(
            read_named("nope", Some(&agent), Some(&home)),
            Err(ConfigError::Unknown)
        ));
        assert!(matches!(
            write_named("nope", "{}", Some(&agent), Some(&home)),
            Err(ConfigError::Unknown)
        ));
        let missing = read_named("surf-cli", Some(&agent), Some(&home)).unwrap();
        assert!(missing.missing);
        assert_eq!(missing.content, "");
        assert!(Path::new(&missing.path).starts_with(&home));

        let invalid = write_named(
            "surf-cli",
            r#"{"apiKey":"sk-secret""#,
            Some(&agent),
            Some(&home),
        )
        .unwrap_err();
        let text = invalid.to_string();
        assert!(text.contains("Invalid JSON"));
        assert!(!text.contains("sk-secret"));
        assert!(!home.join("surf.json").exists());

        write_named("pi-web-access", "{\"key\":1}\n", Some(&agent), Some(&home)).unwrap();
        let saved = read_named("pi-web-access", Some(&agent), Some(&home)).unwrap();
        assert!(!saved.missing);
        assert_eq!(saved.content, "{\"key\":1}\n");
        assert!(Path::new(&saved.path).starts_with(&agent));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn annotate_adds_setup_config_and_docs_without_guessing() {
        let dir =
            std::env::temp_dir().join(format!("spopi-pkg-docs-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("package.json"),
            r#"{"homepage":"https://example.com/docs","repository":{"url":"git+https://github.com/acme/pkg.git"}}"#,
        )
        .unwrap();
        let mut listed = json!({
            "source": "npm:surf-cli",
            "packageName": "surf-cli",
            "installedPath": dir.display().to_string(),
        });
        annotate_listed_package(&mut listed);
        assert_eq!(listed["guidedSetup"], true);
        assert_eq!(listed["configKind"], "file");
        assert!(listed["configPath"]
            .as_str()
            .unwrap()
            .ends_with("surf.json"));
        assert_eq!(listed["homepage"], "https://example.com/docs");
        assert_eq!(listed["repository"], "https://github.com/acme/pkg");

        let mut plain = json!({ "source": "npm:something-else", "packageName": "something-else" });
        annotate_listed_package(&mut plain);
        assert!(plain.get("guidedSetup").is_none());
        assert!(plain.get("configKind").is_none());
        assert!(plain.get("configPath").is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
