//! Read-only QSettings import. The original registry values and transcripts are never changed.
use super::*;

fn bool_value(value: &Value) -> Option<bool> {
    match value {
        Value::Bool(value) => Some(*value),
        Value::Number(value) => match value.as_i64() { Some(0) => Some(false), Some(1) => Some(true), _ => None },
        Value::String(value) => match value.to_lowercase().as_str() { "true" | "1" => Some(true), "false" | "0" => Some(false), _ => None },
        _ => None,
    }
}

fn merge(prefs: &mut Preferences, legacy: &Value, existing: bool) -> Result<Value, String> {
    if let Some(report) = &prefs.legacy_migration { return Ok(report.clone()); }
    let pins = match legacy.get("pinnedSessions") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::String(pin)) => vec![pin.clone()],
        Some(Value::Array(values)) => values.iter().map(|value| value.as_str().map(str::to_owned).ok_or("Unsupported legacy pinned-session format".to_string())).collect::<Result<Vec<_>, _>>()?,
        _ => return Err("Unsupported legacy pinned-session format; original settings were preserved".into()),
    };
    let drafts = match legacy.get("drafts") {
        None | Some(Value::Null) => serde_json::Map::new(),
        Some(Value::String(text)) => serde_json::from_str::<Value>(text).map_err(|_| "Legacy drafts could not be decoded; original settings were preserved")?.as_object().cloned().ok_or("Legacy drafts must be an object")?,
        Some(Value::Object(values)) => values.clone(),
        _ => return Err("Unsupported legacy draft format; original settings were preserved".into()),
    };
    if drafts.values().any(|value| !value.is_string()) { return Err("Unsupported legacy draft value; original settings were preserved".into()); }
    let mut display = serde_json::Map::new();
    for key in ["enterSend", "autoCompaction", "autoRetry", "saveDrafts", "showLog"] {
        if let Some(value) = legacy.get(key) {
            display.insert(key.to_string(), json!(bool_value(value).ok_or_else(|| format!("Unsupported legacy {key} preference"))?));
        }
    }
    if let Some(value) = legacy.get("fontSize") {
        let number = value.as_i64().or_else(|| value.as_str().and_then(|text| text.parse::<i64>().ok())).ok_or("Unsupported legacy font size")?;
        display.insert("fontSize".into(), json!(number.clamp(11, 22)));
    }
    let pin_count = prefs.pinned.len();
    for pin in pins { if !pin.is_empty() { prefs.pinned.insert(pin); } }
    if !existing { prefs.save_drafts = display.get("saveDrafts").and_then(Value::as_bool).unwrap_or(true); }
    // An existing native persistence preference wins over the imported value.
    display.insert("saveDrafts".into(), json!(prefs.save_drafts));
    let draft_count = prefs.drafts.len();
    if prefs.save_drafts {
        for (key, value) in drafts { prefs.drafts.entry(key).or_insert(value); }
    }
    for (key, value) in display { prefs.display_preferences.entry(key).or_insert(value); }
    let report = json!({"version":1,"source":"QSettings(PiChats,Desktop)","pinsAdded":prefs.pinned.len()-pin_count,"draftsAdded":prefs.drafts.len()-draft_count});
    prefs.legacy_migration = Some(report.clone());
    Ok(report)
}

fn migrate_at(path: &Path, legacy: &Value) -> Result<Value, String> {
    let existing = path.exists();
    let mut prefs: Preferences = if existing {
        serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|_| "Current chat preferences are invalid; migration did not overwrite them")?
    } else { Preferences::default() };
    if prefs.legacy_migration.is_some() || legacy.as_object().is_none_or(|map| map.is_empty()) {
        return Ok(json!({"displayPreferences":prefs.display_preferences,"migration":prefs.legacy_migration}));
    }
    let report = merge(&mut prefs, legacy, existing)?;
    let parent = path.parent().ok_or("Invalid preferences path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let backup = parent.join(format!("pi-chats-legacy-backup-{}.json", Uuid::new_v4()));
    let bytes = serde_json::to_vec_pretty(&json!({"source":legacy,"previousNativePreferences":if existing { Some(serde_json::from_slice::<Value>(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?) } else { None }})).map_err(|e| e.to_string())?;
    let mut output = OpenOptions::new().write(true).create_new(true).open(&backup).map_err(|e| e.to_string())?;
    output.write_all(&bytes).and_then(|_| output.sync_all()).map_err(|e| e.to_string())?;
    write_preferences_at(&prefs, path)?;
    // Metadata only: no drafts, pins, transcript content or provider configuration in the log.
    let log = parent.join("pi-chats-migration.json");
    fs::write(log, serde_json::to_vec_pretty(&report).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(json!({"displayPreferences":prefs.display_preferences,"migration":report}))
}

#[cfg(windows)]
fn read_registry_at(key_path: &str) -> Result<Value, String> {
    use std::{os::windows::process::CommandExt, process::Command};
    let script = r#"$ErrorActionPreference='Stop';[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$key=Get-Item -LiteralPath $env:CLOUDTOOLS_LEGACY_REGISTRY_KEY -ErrorAction SilentlyContinue
$result=@{}
if($key){foreach($name in @('fontSize','enterSend','autoCompaction','autoRetry','saveDrafts','showLog','pinnedSessions','drafts')){if($key.GetValueNames() -contains $name){$result[$name]=$key.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}}}
ConvertTo-Json -InputObject $result -Depth 10 -Compress"#;
    let output = Command::new("powershell.exe").env("CLOUDTOOLS_LEGACY_REGISTRY_KEY",key_path).creation_flags(0x08000000).args(["-NoProfile", "-NonInteractive", "-Command", script]).output().map_err(|_| "Legacy settings could not be read")?;
    if !output.status.success() { return Err("Legacy settings could not be read; original settings were preserved".into()); }
    serde_json::from_slice(&output.stdout).map_err(|_| "Legacy settings returned an unsupported encoding".into())
}

pub(super) fn migrate() -> Result<Value, String> {
    let _guard = PREFERENCES_LOCK.lock().map_err(|_| "Preferences are unavailable")?;
    let path = prefs_path();
    let legacy = if env::var_os("CLOUDTOOLS_SKIP_LEGACY_MIGRATION").is_some() || preferences_for_update()?.legacy_migration.is_some() { json!({}) } else {
        #[cfg(windows)] { read_registry_at(r"Registry::HKEY_CURRENT_USER\Software\PiChats\Desktop")? }
        #[cfg(not(windows))] { json!({}) }
    };
    migrate_at(&path, &legacy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn reads_real_qsettings_registry_types_and_unicode_from_disposable_key() {
        use std::{os::windows::process::CommandExt, process::Command};
        struct RegistryFixture(String);
        impl Drop for RegistryFixture {
            fn drop(&mut self) {
                let _=Command::new("powershell.exe").creation_flags(0x08000000).env("CLOUDTOOLS_LEGACY_REGISTRY_KEY",&self.0).args(["-NoProfile","-NonInteractive","-Command",r"Remove-Item -LiteralPath $env:CLOUDTOOLS_LEGACY_REGISTRY_KEY -Recurse -Force -ErrorAction SilentlyContinue"]).output();
            }
        }
        // Types captured from PySide6 6.12.1 QSettings in inspect_legacy_qsettings.py.
        let fixture:Value=serde_json::from_str(include_str!("../../scripts/fixtures/legacy-qsettings.json")).unwrap();
        let key=RegistryFixture(format!(r"Registry::HKEY_CURRENT_USER\Software\CloudToolsAcceptance-{}",Uuid::new_v4()));
        let script=r#"$ErrorActionPreference='Stop';$null=New-Item -Path $env:CLOUDTOOLS_LEGACY_REGISTRY_KEY -Force;$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:CLOUDTOOLS_LEGACY_REGISTRY_KEY.Substring(28),$true)
$fixture=ConvertFrom-Json -InputObject $env:CLOUDTOOLS_LEGACY_FIXTURE
foreach($property in $fixture.PSObject.Properties){$v=$property.Value.value;if($property.Value.kind -eq 7){$v=[string[]]$v};if($property.Value.kind -eq 4){$v=[int]$v};$key.SetValue($property.Name,$v,[Microsoft.Win32.RegistryValueKind]$property.Value.kind)}"#;
        let output=Command::new("powershell.exe").creation_flags(0x08000000).env("CLOUDTOOLS_LEGACY_REGISTRY_KEY",&key.0).env("CLOUDTOOLS_LEGACY_FIXTURE",fixture.to_string()).args(["-NoProfile","-NonInteractive","-Command",script]).output().unwrap();assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr));
        let source=read_registry_at(&key.0).unwrap();let mut prefs=Preferences::default();merge(&mut prefs,&source,false).unwrap();
        assert_eq!(prefs.drafts["29e67821bedc391a811d7fd8"],"سلام fixture draft");assert_eq!(prefs.pinned.len(),2);assert_eq!(prefs.display_preferences["autoCompaction"],false);assert_eq!(prefs.display_preferences["fontSize"],15);
    }

    #[test]
    fn import_is_idempotent_and_preserves_current_values_and_original_backup() {
        let dir = env::temp_dir().join(format!("cloudtools-migration-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();let path=dir.join("preferences.json");
        let mut current=Preferences::default();current.drafts.insert("old-key".into(),json!("current draft"));
        current.display_preferences.insert("fontSize".into(),json!(18));write_preferences_at(&current,&path).unwrap();
        let original=fs::read(&path).unwrap();
        let legacy=json!({"pinnedSessions":["pin"],"drafts":"{\"old-key\":\"legacy draft\",\"other-key\":\"سلام\"}","fontSize":"14","enterSend":"true","autoRetry":0});
        let result=migrate_at(&path,&legacy).unwrap();let first=fs::read(&path).unwrap();
        assert_eq!(result["displayPreferences"]["fontSize"],18);assert_eq!(result["displayPreferences"]["enterSend"],true);
        let prefs:Preferences=serde_json::from_slice(&first).unwrap();assert_eq!(prefs.drafts["old-key"],"current draft");assert_eq!(prefs.drafts["other-key"],"سلام");assert!(prefs.pinned.contains("pin"));
        migrate_at(&path,&json!({"drafts":"{\"new\":\"ignored\"}"})).unwrap();assert_eq!(first,fs::read(&path).unwrap());
        let backups=fs::read_dir(&dir).unwrap().filter_map(Result::ok).filter(|entry|entry.file_name().to_string_lossy().starts_with("pi-chats-legacy-backup-")).collect::<Vec<_>>();assert_eq!(backups.len(),1);
        let backup:Value=serde_json::from_slice(&fs::read(backups[0].path()).unwrap()).unwrap();assert_eq!(backup["source"],legacy);assert_eq!(backup["previousNativePreferences"],serde_json::from_slice::<Value>(&original).unwrap());
        let log=fs::read_to_string(dir.join("pi-chats-migration.json")).unwrap();assert!(!log.contains("current draft"));assert!(!log.contains("سلام"));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn malformed_input_and_existing_preferences_are_never_overwritten() {
        let dir=env::temp_dir().join(format!("cloudtools-migration-{}",Uuid::new_v4()));fs::create_dir_all(&dir).unwrap();let path=dir.join("prefs.json");
        assert!(migrate_at(&path,&json!({"drafts":"invalid"})).is_err());assert!(!path.exists());
        assert!(migrate_at(&path,&json!({"pinnedSessions":[1,2,3]})).is_err());assert!(!path.exists());
        fs::write(&path,"broken current settings").unwrap();assert!(migrate_at(&path,&json!({"fontSize":14})).is_err());assert_eq!(fs::read_to_string(&path).unwrap(),"broken current settings");fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn disabled_draft_storage_and_legacy_path_keys_are_respected() {
        let mut prefs=Preferences::default();merge(&mut prefs,&json!({"saveDrafts":"false","drafts":"{\"key\":\"private draft\"}"}),false).unwrap();assert!(!prefs.save_drafts);assert!(prefs.drafts.is_empty());
        assert_eq!(legacy_key(Path::new(r"\\?\C:\Users\Example\session.jsonl")),legacy_key(Path::new(r"c:\users\example\session.jsonl")));
        assert_eq!(legacy_key(Path::new(r"\\?\UNC\Server\Sessions\a.jsonl")),legacy_key(Path::new(r"\\server\sessions\a.jsonl")));
        assert_eq!(legacy_key(Path::new("/tmp/session.jsonl")),"29e67821bedc391a811d7fd8");
    }
}
