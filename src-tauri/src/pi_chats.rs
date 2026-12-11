use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use uuid::Uuid;
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use unicode_normalization::UnicodeNormalization;

static PREFERENCES_LOCK: Mutex<()> = Mutex::new(());
#[path = "legacy_preferences.rs"]
mod legacy_preferences;

pub fn migrate_legacy_preferences() -> Result<Value, String> { legacy_preferences::migrate() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub key: String,
    pub legacy_key: String,
    pub file: String,
    pub cwd: String,
    pub title: String,
    pub updated: u64,
    pub count: usize,
    pub session_id: String,
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub text: String,
    pub timestamp: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub summary: ConversationSummary,
    pub messages: Vec<ChatMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    pinned: HashSet<String>,
    titles: serde_json::Map<String, Value>,
    drafts: serde_json::Map<String, Value>,
    #[serde(default = "default_save_drafts")]
    save_drafts: bool,
    #[serde(default)]
    display_preferences: serde_json::Map<String, Value>,
    #[serde(default)]
    legacy_migration: Option<Value>,
}

fn default_save_drafts() -> bool { true }

impl Default for Preferences {
    fn default() -> Self { Self { pinned: HashSet::new(), titles: serde_json::Map::new(), drafts: serde_json::Map::new(), save_drafts: true, display_preferences: serde_json::Map::new(), legacy_migration: None } }
}

fn stable_key(path: &Path) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in path.to_string_lossy().to_lowercase().bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn legacy_key(path: &Path) -> String {
    let text = path.to_string_lossy();
    let normalized = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") { format!(r"\\{unc}") }
        else { text.strip_prefix(r"\\?\").unwrap_or(&text).to_string() };
    format!("{:x}", Sha256::digest(normalized.to_lowercase().as_bytes()))[..24].to_string()
}

fn local_root() -> PathBuf {
    env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| env::var_os("APPDATA").map(PathBuf::from))
        .or_else(|| env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("AppData/Local")))
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".local/share")))
        .unwrap_or_else(env::temp_dir)
        .join("CloudTools")
}

fn prefs_path() -> PathBuf { local_root().join("pi-chats-ui.json") }

fn preferences() -> Preferences {
    fs::read(prefs_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn preferences_for_update() -> Result<Preferences, String> {
    match fs::read(prefs_path()) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "Current chat preferences are invalid and were not overwritten".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Preferences::default()),
        Err(error) => Err(error.to_string()),
    }
}

fn write_preferences(prefs: &Preferences) -> Result<(), String> { write_preferences_at(prefs, &prefs_path()) }

fn write_preferences_at(prefs: &Preferences, path: &Path) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid preferences path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = parent.join(format!(".pi-chats-{}.tmp", Uuid::new_v4()));
    let bytes = serde_json::to_vec_pretty(prefs).map_err(|e| e.to_string())?;
    let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|e| e.to_string())?;
    #[cfg(unix)] {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    file.write_all(&bytes).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| { let _ = fs::remove_file(&tmp); e.to_string() })
}

fn expanded_path(s: &str) -> PathBuf {
    let home = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME")).map(|value| value.to_string_lossy().into_owned()).unwrap_or_default();
    let value = if s.starts_with('~') && (s.len() == 1 || s.as_bytes().get(1).is_some_and(|b| *b == b'/' || *b == b'\\')) {
        format!("{home}{}", &s[1..])
    } else { s.to_string() };
    let mut result = String::new();
    let mut rest = value.as_str();
    while let Some(start) = rest.find('%') {
        result.push_str(&rest[..start]);
        let tail = &rest[start + 1..];
        let Some(end) = tail.find('%') else { result.push_str(&rest[start..]); rest = ""; break };
        let name = &tail[..end];
        result.push_str(&env::var(name).unwrap_or_else(|_| format!("%{name}%")));
        rest = &tail[end + 1..];
    }
    result.push_str(rest);
    PathBuf::from(result)
}

fn pi_config_path() -> Option<PathBuf> { Some(config_file_path()) }

fn read_pi_config() -> Value {
    pi_config_path().and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or(Value::Null)
}

fn config_file_path() -> PathBuf {
    env::var_os("PI_CHATS_HOME").map(PathBuf::from).unwrap_or_else(|| env::var_os("APPDATA").map(PathBuf::from).or_else(|| env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("AppData/Roaming"))).unwrap_or_else(|| env::temp_dir()).join("Pi Chats")).join("config.json")
}

pub fn configured_paths() -> Value {
    let config = read_pi_config();
    json!({
        "agentDir": configured_agent_dir().to_string_lossy(),
        "sessionDir": session_root().to_string_lossy(),
        "nodePath": config.get("nodePath").and_then(Value::as_str).unwrap_or("")
    })
}

pub fn save_configured_paths(agent_dir: String, session_dir: String, node_path: String) -> Result<(), String> {
    let agent = PathBuf::from(agent_dir.trim());
    let sessions = PathBuf::from(session_dir.trim());
    let node = PathBuf::from(node_path.trim());
    if !agent.is_absolute() || !agent.is_dir() { return Err("Agent directory must be an existing absolute folder".into()); }
    if !sessions.is_absolute() { return Err("Session directory must be an absolute folder path".into()); }
    fs::create_dir_all(&sessions).map_err(|e| format!("Could not create Pi session directory: {e}"))?;
    if !node.as_os_str().is_empty() && (!node.is_absolute() || !node.is_file()) { return Err("Node path must be an existing absolute file".into()); }
    let path = config_file_path();
    fs::create_dir_all(path.parent().ok_or("Invalid configuration directory")?).map_err(|e| e.to_string())?;
    if fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.file_type().is_symlink()) { return Err("Pi Chats config file cannot be a symbolic link".into()); }
    let mut config = read_pi_config().as_object().cloned().unwrap_or_default();
    config.insert("agentDir".into(), json!(agent.to_string_lossy()));
    config.insert("sessionDir".into(), json!(sessions.to_string_lossy()));
    if node.as_os_str().is_empty() { config.remove("nodePath"); } else { config.insert("nodePath".into(), json!(node.to_string_lossy())); }
    let parent = path.parent().ok_or("Invalid configuration directory")?;
    let temporary = parent.join(format!(".pi-chats-config-{}.tmp", Uuid::new_v4()));
    let backup = parent.join(format!("config.json.{}.bak", Uuid::new_v4()));
    let data = serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?;
    let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|e| e.to_string())?;
    file.write_all(&data).and_then(|_| file.sync_all()).map_err(|e| { let _ = fs::remove_file(&temporary); e.to_string() })?;
    let had_previous = path.exists();
    if had_previous { fs::copy(&path, &backup).map_err(|e| { let _ = fs::remove_file(&temporary); e.to_string() })?; }
    if had_previous { fs::remove_file(&path).map_err(|e| { let _ = fs::remove_file(&temporary); let _ = fs::remove_file(&backup); e.to_string() })?; }
    if let Err(error) = fs::rename(&temporary, &path) {
        if had_previous { let _ = fs::rename(&backup, &path); }
        let _ = fs::remove_file(&temporary);
        return Err(error.to_string());
    }
    Ok(())
}

pub fn configured_agent_dir() -> PathBuf {
    let config = read_pi_config();
    config.get("agentDir").and_then(Value::as_str).filter(|s| !s.is_empty()).map(expanded_path)
        .or_else(|| env::var_os("PI_CODING_AGENT_DIR").map(PathBuf::from))
        .or_else(|| env::var_os("USERPROFILE").or_else(|| env::var_os("HOME")).map(PathBuf::from).map(|p| p.join(".pi/agent")))
        .unwrap_or_else(|| env::temp_dir().join(".pi/agent"))
}

pub fn configured_session_root() -> PathBuf { session_root() }

pub fn configured_node_path() -> Option<PathBuf> {
    let config = read_pi_config();
    config.get("nodePath").and_then(Value::as_str).filter(|s| !s.is_empty()).map(expanded_path)
        .filter(|p| p.is_file())
        .or_else(|| env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("pi-node/current/node.exe")).filter(|p| p.is_file()))
        .or_else(|| env::var_os("APPDATA").map(|p| PathBuf::from(p).join("npm/node.exe")).filter(|p| p.is_file()))
}

fn session_root() -> PathBuf {
    let config = read_pi_config();
    let mut agent = config.get("agentDir").and_then(Value::as_str).filter(|s| !s.is_empty()).map(expanded_path)
        .or_else(|| env::var_os("PI_CODING_AGENT_DIR").map(PathBuf::from));
    if let Some(dir) = config.get("sessionDir").and_then(Value::as_str).filter(|s| !s.is_empty()) { return expanded_path(dir); }
    if let Some(value) = env::var_os("PI_CODING_AGENT_SESSION_DIR") { return PathBuf::from(value); }
    let agent = agent.take().unwrap_or_else(|| env::var_os("USERPROFILE").or_else(|| env::var_os("HOME")).map(PathBuf::from).unwrap_or_default().join(".pi/agent"));
    let settings = fs::read(agent.join("settings.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or(Value::Null);
    settings.get("sessionDir").and_then(Value::as_str).map(expanded_path).unwrap_or_else(|| agent.join("sessions"))
}

fn normalize_search(text: &str) -> String {
    text.nfkc().flat_map(|ch| ch.to_lowercase()).map(|ch| match ch {
        'ي' | 'ى' => 'ی', 'ك' => 'ک', 'ۀ' | 'ة' => 'ه', 'أ' | 'إ' | 'ٱ' => 'ا',
        'ؤ' => 'و', '\u{200c}' | '\u{200d}' | '\u{200e}' | '\u{200f}' | '\u{0640}' => ' ',
        '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4', '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9',
        '۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4', '۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9',
        other => other,
    }).filter(|ch| !matches!(*ch, '\u{0300}'..='\u{036f}' | '\u{064b}'..='\u{065f}' | '\u{0670}')).collect()
}

fn text_of_content(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|part| {
            let kind = part.get("type").and_then(Value::as_str).unwrap_or("");
            let text = match kind {
                "text" | "thinking" => part.get("text").and_then(Value::as_str).map(str::to_owned),
                "toolCall" => Some(format!("Tool call: {}\n{}", part.get("name").and_then(Value::as_str).unwrap_or("tool"), serde_json::to_string_pretty(part.get("arguments").unwrap_or(&Value::Null)).unwrap_or_default())),
                "toolResult" => Some(format!("Tool result: {}\n{}", part.get("toolName").and_then(Value::as_str).unwrap_or("tool"), part.get("content").map(text_of_content).unwrap_or_default())),
                "image" => Some("[Image]".into()),
                _ => None,
            };
            text.filter(|s| !s.is_empty())
        }).collect::<Vec<_>>().join("\n\n"),
        _ => String::new(),
    }
}

fn safe_walk(root: &Path, at: &Path, result: &mut Vec<PathBuf>) -> Result<(), String> {
    for item in fs::read_dir(at).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        let path = item.path();
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() { continue; }
        if meta.is_dir() { safe_walk(root, &path, result)?; }
        else if meta.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl")) {
            let canonical = path.canonicalize().map_err(|e| e.to_string())?;
            if canonical.starts_with(root) { result.push(canonical); }
        }
    }
    Ok(())
}

fn active_branch(entries: &[Value]) -> Vec<&Value> {
    let indexed: HashMap<&str, &Value> = entries.iter()
        .filter(|entry| entry.get("type").and_then(Value::as_str) != Some("session"))
        .filter_map(|entry| entry.get("id").and_then(Value::as_str).map(|id| (id, entry)))
        .collect();
    if indexed.is_empty() { return entries.iter().collect(); }
    let mut chain = Vec::new();
    let mut visited = HashSet::new();
    let mut cursor = entries.iter().rev()
        .find(|entry| entry.get("type").and_then(Value::as_str) != Some("session") && entry.get("id").and_then(Value::as_str).is_some())
        .and_then(|entry| entry.get("id").and_then(Value::as_str))
        .and_then(|id| indexed.get(id).copied());
    while let Some(entry) = cursor {
        let Some(id) = entry.get("id").and_then(Value::as_str) else { break; };
        if !visited.insert(id.to_owned()) { break; }
        chain.push(entry);
        cursor = entry.get("parentId").and_then(Value::as_str).and_then(|parent| indexed.get(parent).copied());
    }
    chain.reverse();
    chain
}

fn session_data(file: &Path, prefs: &Preferences) -> Result<(ConversationSummary, Vec<ChatMessage>), String> {
    let root = session_root().canonicalize().map_err(|e| format!("Pi session directory is unavailable: {e}"))?;
    let candidate = file.to_path_buf();
    let candidate_meta = fs::symlink_metadata(&candidate).map_err(|e| e.to_string())?;
    if candidate_meta.file_type().is_symlink() { return Err("Symbolic-link sessions are not supported".into()); }
    let file = candidate.canonicalize().map_err(|e| e.to_string())?;
    if !file.starts_with(&root) || !file.is_file() || file.extension().is_none_or(|ext| !ext.eq_ignore_ascii_case("jsonl")) { return Err("Session path is outside the configured Pi session directory".into()); }
    let read = BufReader::new(fs::File::open(&file).map_err(|e| e.to_string())?);
    let mut entries = Vec::<Value>::new();
    for line in read.lines() {
        let line = line.map_err(|e| e.to_string())?;
        if line.len() > 8 * 1024 * 1024 { continue; }
        if let Ok(value) = serde_json::from_str::<Value>(&line) { if value.is_object() { entries.push(value); } }
    }
    let header = entries.iter().find(|e| e.get("type").and_then(Value::as_str) == Some("session"));
    let header = header.ok_or("Session header missing")?;
    let session_id = header.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()).ok_or("Session ID is missing")?.to_string();
    let cwd = header.get("cwd").and_then(Value::as_str).ok_or("Session project path is missing")?.to_string();
    let user_text = entries.iter().find_map(|e| {
        if e.get("type").and_then(Value::as_str) != Some("message") { return None; }
        let m = e.get("message")?;
        (m.get("role").and_then(Value::as_str) == Some("user")).then(|| text_of_content(m.get("content").unwrap_or(&Value::Null)))
    }).unwrap_or_default();
    let named = entries.iter().rev().find_map(|e| {
        (e.get("type").and_then(Value::as_str) == Some("session_info")).then(|| e.get("name").and_then(Value::as_str)).flatten().map(str::to_owned)
    }).unwrap_or_default();
    let key = stable_key(&file);
    let title = prefs.titles.get(&key).and_then(Value::as_str).map(str::to_owned).filter(|s| !s.is_empty()).unwrap_or_else(|| {
        let title = if named.is_empty() { user_text.split_whitespace().collect::<Vec<_>>().join(" ") } else { named };
        if title.is_empty() { "Untitled conversation".into() } else { title.chars().take(180).collect() }
    });
    let mut messages = Vec::new();
    for entry in active_branch(&entries).into_iter().filter(|e| e.get("type").and_then(Value::as_str) == Some("message")) {
        let Some(message) = entry.get("message") else { continue };
        let Some(role) = message.get("role").and_then(Value::as_str) else { continue };
        if role != "user" && role != "assistant" { continue; }
        let mut text = text_of_content(message.get("content").unwrap_or(&Value::Null));
        if let Some(error) = message.get("errorMessage").and_then(Value::as_str).filter(|s| !s.is_empty()) { text.push_str("\n\n"); text.push_str(error); }
        if text.trim().is_empty() { continue; }
        messages.push(ChatMessage {
            role: role.into(), text,
            timestamp: message.get("timestamp").and_then(Value::as_str).map(str::to_owned),
            model: message.get("model").and_then(Value::as_str).map(str::to_owned),
        });
    }
    let meta = fs::metadata(&file).map_err(|e| e.to_string())?;
    let updated = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    let summary = ConversationSummary { key: key.clone(), legacy_key: legacy_key(&file), file: file.to_string_lossy().into_owned(), cwd, title, updated, count: messages.len(), session_id, pinned: prefs.pinned.contains(&key) || prefs.pinned.contains(&legacy_key(&file)) };
    Ok((summary, messages))
}

pub fn list_conversations(query: Option<String>) -> Result<Vec<ConversationSummary>, String> {
    let root = session_root();
    if !root.exists() { return Ok(Vec::new()); }
    if !root.is_dir() { return Err("Configured Pi session path is not a directory".into()); }
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let mut files = Vec::new(); safe_walk(&root, &root, &mut files)?;
    let prefs = preferences();
    let search = normalize_search(&query.unwrap_or_default());
    let mut summaries = files.into_iter().filter_map(|file| session_data(&file, &prefs).ok())
        .filter(|(summary, messages)| search.is_empty() || normalize_search(&format!("{}\n{}\n{}\n{}", summary.title, summary.cwd, summary.file, messages.iter().map(|message| message.text.as_str()).collect::<Vec<_>>().join("\n"))).contains(&search))
        .map(|(summary, _)| summary)
        .collect::<Vec<_>>();
    summaries.sort_by(|a,b| b.pinned.cmp(&a.pinned).then(b.updated.cmp(&a.updated)));
    Ok(summaries)
}

pub fn get_conversation(file: String) -> Result<Conversation, String> {
    let prefs = preferences();
    let (summary, messages) = session_data(Path::new(&file), &prefs)?;
    Ok(Conversation { summary, messages })
}

pub fn validate_session_path(file: &str) -> Result<(), String> {
    safe_session_file(file).map(|_| ())
}

fn safe_session_file(file: &str) -> Result<(PathBuf, PathBuf), String> {
    let root = session_root().canonicalize().map_err(|e| e.to_string())?;
    let candidate = PathBuf::from(file);
    let metadata = fs::symlink_metadata(&candidate).map_err(|e| e.to_string())?;
    if metadata.file_type().is_symlink() { return Err("Symbolic-link sessions are not supported".into()); }
    let path = candidate.canonicalize().map_err(|e| e.to_string())?;
    if !path.starts_with(&root) || path.extension().is_none_or(|ext| !ext.eq_ignore_ascii_case("jsonl")) || !path.is_file() {
        return Err("Only a Pi session file inside the configured session directory can be changed".into());
    }
    Ok((root, path))
}

pub fn set_conversation_title(file: String, title: String) -> Result<(), String> {
    let _guard = PREFERENCES_LOCK.lock().map_err(|_| "Preferences are unavailable")?;
    let (_, path) = safe_session_file(&file)?;
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 180 { return Err("Title must contain 1–180 characters".into()); }
    let mut prefs = preferences_for_update()?;
    let key = stable_key(&path);
    prefs.titles.insert(key, json!(title));
    write_preferences(&prefs)
}

pub fn toggle_pin(file: String, pinned: bool) -> Result<(), String> {
    let _guard = PREFERENCES_LOCK.lock().map_err(|_| "Preferences are unavailable")?;
    let (_, path) = safe_session_file(&file)?;
    let mut prefs = preferences_for_update()?;
    let key = stable_key(&path);
    prefs.pinned.remove(&legacy_key(&path));
    if pinned { prefs.pinned.insert(key); } else { prefs.pinned.remove(&key); }
    write_preferences(&prefs)
}

pub fn save_draft(key: String, draft: String, legacy: Option<String>) -> Result<(), String> {
    let _guard = PREFERENCES_LOCK.lock().map_err(|_| "Preferences are unavailable")?;
    if key.len() > 32_768 || draft.len() > 100_000 { return Err("Draft exceeds its allowed size".into()); }
    let mut prefs = preferences_for_update()?;
    if !prefs.save_drafts { return Ok(()); }
    if let Some(old) = legacy { prefs.drafts.remove(&old); }
    prefs.drafts.insert(key, json!(draft));
    write_preferences(&prefs)
}

pub fn set_draft_persistence(enabled: bool) -> Result<(), String> {
    let _guard = PREFERENCES_LOCK.lock().map_err(|_| "Preferences are unavailable")?;
    let mut prefs = preferences_for_update()?;
    prefs.save_drafts = enabled;
    if !enabled { prefs.drafts.clear(); }
    write_preferences(&prefs)
}

pub fn load_draft(key: String, legacy: Option<String>) -> Option<String> {
    let prefs = preferences();
    prefs.drafts.get(&key).or_else(|| legacy.as_ref().and_then(|old| prefs.drafts.get(old))).and_then(Value::as_str).map(str::to_owned)
}

fn trash_dir(root: &Path) -> PathBuf {
    let name = root.file_name().and_then(|n| n.to_str()).unwrap_or("sessions");
    root.parent().unwrap_or(root).join(format!(".{name}-pi-chats-trash"))
}

fn resolve_restore_target(root: &Path, target: &Path) -> Result<PathBuf, String> {
    let mut probe = target.to_path_buf();
    let mut missing = Vec::new();
    while fs::symlink_metadata(&probe).is_err() {
        let name = probe.file_name().ok_or("Invalid recovery target")?.to_os_string();
        missing.push(name);
        probe = probe.parent().ok_or("Invalid recovery target")?.to_path_buf();
    }
    let mut resolved = probe.canonicalize().map_err(|e| e.to_string())?;
    if !resolved.starts_with(root) { return Err("Restore target resolves outside the Pi session directory".into()); }
    for name in missing.iter().rev() { resolved.push(name); }
    if !resolved.starts_with(root) { return Err("Restore target is outside the Pi session directory".into()); }
    Ok(resolved)
}

pub fn delete_conversation(file: String, title: String) -> Result<(), String> {
    let (root, path) = safe_session_file(&file)?;
    let trash = trash_dir(&root);
    fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
    if fs::symlink_metadata(&trash).map_err(|e| e.to_string())?.file_type().is_symlink() { return Err("Trash directory must not be a symbolic link".into()); }
    let folder = trash.join(Uuid::new_v4().to_string()); fs::create_dir(&folder).map_err(|e| e.to_string())?;
    let moved = folder.join("session.deleted");
    let manifest = folder.join("manifest.json");
    let record = json!({"original": path, "title": title, "deletedAt": std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()});
    fs::write(&manifest, serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    if let Err(error) = fs::rename(&path, &moved) { let _ = fs::remove_file(manifest); let _ = fs::remove_dir(folder); return Err(error.to_string()); }
    Ok(())
}

pub fn list_deleted() -> Result<Vec<Value>, String> {
    let session_root = session_root();
    if !session_root.exists() { return Ok(Vec::new()); }
    if !session_root.is_dir() { return Err("Configured Pi session path is not a directory".into()); }
    let root = session_root.canonicalize().map_err(|e| e.to_string())?;
    let trash = trash_dir(&root);
    if !trash.exists() { return Ok(Vec::new()); }
    if fs::symlink_metadata(&trash).map_err(|e| e.to_string())?.file_type().is_symlink() { return Err("Trash directory must not be a symbolic link".into()); }
    let mut records = Vec::new();
    for entry in fs::read_dir(&trash).map_err(|e| e.to_string())? {
        let folder = entry.map_err(|e| e.to_string())?.path();
        if !folder.is_dir() || fs::symlink_metadata(&folder).map_err(|e| e.to_string())?.file_type().is_symlink() { continue; }
        let manifest = folder.join("manifest.json");
        let deleted = folder.join("session.deleted");
        if fs::symlink_metadata(&manifest).is_ok_and(|metadata| metadata.file_type().is_symlink())
            || fs::symlink_metadata(&deleted).is_ok_and(|metadata| metadata.file_type().is_symlink()) { continue; }
        let Ok(mut record) = fs::read(&manifest).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).ok_or(()) else { continue };
        let Some(original) = record.get("original").and_then(Value::as_str).map(PathBuf::from) else { continue };
        if !original.starts_with(&root) || !deleted.is_file() { continue; }
        if let Some(map) = record.as_object_mut() { map.insert("folder".into(), json!(folder)); }
        records.push(record);
    }
    records.sort_by(|a,b| b.get("deletedAt").and_then(Value::as_u64).cmp(&a.get("deletedAt").and_then(Value::as_u64)));
    Ok(records)
}

pub fn restore_conversation(folder: String) -> Result<String, String> {
    let root = session_root().canonicalize().map_err(|e| e.to_string())?;
    let trash = trash_dir(&root).canonicalize().map_err(|e| e.to_string())?;
    let folder_candidate = PathBuf::from(folder);
    let folder_meta = fs::symlink_metadata(&folder_candidate).map_err(|e| e.to_string())?;
    if folder_meta.file_type().is_symlink() { return Err("Recovery directory must not be a symbolic link".into()); }
    let folder = folder_candidate.canonicalize().map_err(|e| e.to_string())?;
    if folder.parent() != Some(trash.as_path()) { return Err("Restore folder is outside the Pi Chats recovery directory".into()); }
    let manifest_path = folder.join("manifest.json");
    let source = folder.join("session.deleted");
    if fs::symlink_metadata(&manifest_path).map_err(|e| e.to_string())?.file_type().is_symlink()
        || fs::symlink_metadata(&source).map_err(|e| e.to_string())?.file_type().is_symlink() {
        return Err("Recovery files must not be symbolic links".into());
    }
    let manifest: Value = serde_json::from_slice(&fs::read(&manifest_path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let recorded = PathBuf::from(manifest.get("original").and_then(Value::as_str).ok_or("Invalid recovery record")?);
    let original = resolve_restore_target(&root, &recorded)?;
    let original_exists = fs::symlink_metadata(&original).is_ok();
    if original_exists { return Err("Restore refused because the target already exists".into()); }
    fs::create_dir_all(original.parent().ok_or("Invalid session path")?).map_err(|e| e.to_string())?;
    // A rename cannot overwrite an existing file on Windows; the prior existence check is
    // followed by a hard link where supported to preserve no-clobber semantics.
    if fs::hard_link(&source, &original).is_ok() { fs::remove_file(&source).map_err(|e| e.to_string())?; }
    else { if fs::symlink_metadata(&original).is_ok() { return Err("Restore refused: target already exists".into()); } fs::rename(&source, &original).map_err(|e| e.to_string())?; }
    let _ = fs::remove_file(&manifest_path); fs::remove_dir(folder).map_err(|e| e.to_string())?;
    Ok(original.to_string_lossy().into_owned())
}

pub fn export_conversation(file: String, destination: String, format: String) -> Result<(), String> {
    let conversation = get_conversation(file)?;
    let target = PathBuf::from(destination);
    if !matches!(format.as_str(), "html" | "txt") { return Err("Export format must be html or txt".into()); }
    let escaped = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;");
    let content = if format == "html" {
        let mut out = format!("<!doctype html><html><head><meta charset=\"utf-8\"><title>{}</title></head><body><h1>{}</h1>", escaped(&conversation.summary.title), escaped(&conversation.summary.title));
        for message in &conversation.messages { out.push_str(&format!("<article><h2>{}</h2><pre>{}</pre></article>", escaped(&message.role), escaped(&message.text))); }
        out.push_str("</body></html>"); out
    } else {
        let mut out = format!("{}\n{}\n\n", conversation.summary.title, "=".repeat(40));
        for message in &conversation.messages { out.push_str(&format!("{}:\n{}\n\n", message.role, message.text)); } out
    };
    fs::write(target, content).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn renders_text_and_tool_calls() {
        let content = json!([{"type":"text","text":"hello"},{"type":"toolCall","name":"search","arguments":{"q":"x"}}]);
        let rendered = text_of_content(&content);
        assert!(rendered.contains("hello")); assert!(rendered.contains("Tool call: search"));
    }
    #[test]
    fn path_traversal_is_not_accepted_by_component_check() {
        let root = Path::new("C:/user/.pi/agent/sessions");
        let outside = Path::new("C:/user/.pi/agent/other.jsonl");
        assert!(!outside.starts_with(root));
    }
    #[test]
    fn session_transcript_follows_only_the_active_leaf_branch() {
        let entries = vec![
            json!({"type":"session","id":"s","cwd":"."}),
            json!({"type":"message","id":"a","parentId":null,"message":{"role":"user","content":"root"}}),
            json!({"type":"message","id":"left","parentId":"a","message":{"role":"assistant","content":"unused branch"}}),
            json!({"type":"message","id":"right","parentId":"a","message":{"role":"assistant","content":"active branch"}}),
            json!({"type":"message","id":"leaf","parentId":"right","message":{"role":"user","content":"continue"}}),
        ];
        let messages = active_branch(&entries).into_iter()
            .filter(|entry| entry.get("type").and_then(Value::as_str) == Some("message"))
            .filter_map(|entry| entry.get("message").and_then(|message| message.get("content")))
            .filter_map(Value::as_str).collect::<Vec<_>>();
        assert_eq!(messages, vec!["root", "active branch", "continue"]);
    }
}
