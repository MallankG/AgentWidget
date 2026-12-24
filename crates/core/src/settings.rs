//! User settings on disk. Unknown keys survive, broken values fall back one by one.

use crate::{error, files::write_atomic};
use aw_protocol::{ErrorCode, Settings, UiError};
use serde_json::{Map, Value};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

const MIN_SCALE: f64 = 0.25;
const MAX_SCALE: f64 = 4.0;

pub struct SettingsStore {
    path: PathBuf,
    /// Everything in the file, including keys from newer versions.
    raw: Map<String, Value>,
    settings: Settings,
}

impl SettingsStore {
    /// Never fails: a file that cannot be used is set aside and defaults apply.
    pub fn load(path: PathBuf) -> Self {
        let raw = match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap_or_else(
                |_: serde_json::Error| {
                    set_aside(&path);
                    Map::new()
                },
            ),
            Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                set_aside(&path);
                Map::new()
            }
            Err(_) => Map::new(),
        };
        let mut settings = Settings::default();
        for (key, value) in &raw {
            if let Ok(next) = with(&settings, key, value) {
                settings = next;
            }
        }
        Self {
            path,
            raw,
            settings: sane(settings),
        }
    }

    pub fn get(&self) -> &Settings {
        &self.settings
    }

    /// Merges a partial `Settings` object and saves. Nothing changes if any part is invalid.
    pub fn update(&mut self, patch: &Value) -> Result<Settings, UiError> {
        let invalid = |m: String| error(ErrorCode::ConfigInvalid, m);
        let patch = patch
            .as_object()
            .ok_or_else(|| invalid("Settings must be an object.".into()))?;
        let mut settings = self.settings.clone();
        for (key, value) in patch {
            settings = with(&settings, key, value)
                .map_err(|_| invalid(format!("Invalid value for the setting \"{key}\".")))?;
        }
        let settings = sane(settings);
        let mut raw = self.raw.clone();
        raw.extend(to_map(&settings));
        let text = serde_json::to_vec_pretty(&raw).expect("JSON values always serialise");
        write_atomic(&self.path, &text)
            .map_err(|e| error(ErrorCode::Io, format!("Could not save settings: {e}")))?;
        self.raw = raw;
        self.settings = settings.clone();
        Ok(settings)
    }
}

fn to_map(settings: &Settings) -> Map<String, Value> {
    match serde_json::to_value(settings) {
        Ok(Value::Object(map)) => map,
        _ => unreachable!("Settings is a plain struct"),
    }
}

fn with(settings: &Settings, key: &str, value: &Value) -> serde_json::Result<Settings> {
    let mut map = to_map(settings);
    map.insert(key.to_owned(), value.clone());
    serde_json::from_value(Value::Object(map))
}

fn sane(mut settings: Settings) -> Settings {
    settings.scale = settings.scale.clamp(MIN_SCALE, MAX_SCALE);
    settings.muted_agents.sort();
    settings.muted_agents.dedup();
    settings
}

fn set_aside(path: &Path) {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".corrupt");
    let _ = fs::rename(path, path.with_file_name(name));
}

#[cfg(test)]
mod tests {
    use super::*;
    use aw_protocol::AgentKind;
    use serde_json::json;

    fn file(content: &str) -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        fs::write(&path, content).unwrap();
        (tmp, path)
    }

    #[test]
    fn missing_file_gives_defaults_and_update_persists() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("new/settings.json");
        let mut store = SettingsStore::load(path.clone());
        assert_eq!(*store.get(), Settings::default());
        let saved = store
            .update(
                &json!({ "doNotDisturb": true, "mutedAgents": ["codex", "codex"], "scale": 99 }),
            )
            .unwrap();
        assert!(saved.do_not_disturb);
        assert_eq!(saved.muted_agents, [AgentKind::Codex]);
        assert_eq!(saved.scale, MAX_SCALE);
        assert_eq!(*SettingsStore::load(path).get(), saved);
    }

    #[test]
    fn unknown_keys_survive_and_bad_values_fall_back() {
        let (_tmp, path) = file(
            r#"{ "future": {"a": 1}, "sound": true, "scale": "big", "mutedAgents": ["nope"] }"#,
        );
        let mut store = SettingsStore::load(path.clone());
        assert!(store.get().sound);
        assert_eq!(store.get().scale, 1.0);
        store.update(&json!({ "sound": false })).unwrap();
        let raw: Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(raw["future"], json!({ "a": 1 }));
        assert_eq!(raw["sound"], json!(false));
        assert_eq!(raw["scale"], json!(1.0));
    }

    #[test]
    fn corrupt_file_is_kept_aside() {
        for bad in ["{ not json", "[1]", ""] {
            let (tmp, path) = file(bad);
            assert_eq!(*SettingsStore::load(path).get(), Settings::default());
            let kept = fs::read_to_string(tmp.path().join("settings.json.corrupt")).unwrap();
            assert_eq!(kept, bad);
        }
        let (tmp, path) = file("");
        fs::write(&path, b"\xff\xfe").unwrap();
        SettingsStore::load(path);
        assert!(tmp.path().join("settings.json.corrupt").exists());
    }

    #[test]
    fn invalid_patch_changes_nothing() {
        let (_tmp, path) = file("{}");
        let mut store = SettingsStore::load(path.clone());
        for bad in [json!([]), json!({ "sound": true, "scale": "x" })] {
            assert_eq!(
                store.update(&bad).unwrap_err().code,
                ErrorCode::ConfigInvalid
            );
        }
        assert_eq!(*store.get(), Settings::default());
        assert_eq!(fs::read_to_string(path).unwrap(), "{}");
    }
}
