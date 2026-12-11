use crate::database::Database;
use crate::models::{PiSession, SessionStatus};
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex as AsyncMutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PiRpcResponse {
    pub success: bool,
    pub data: Option<Value>,
    pub error: Option<String>,
}

/// Thin native UI adapter for the shared Agent Bridge. This module never
/// launches Pi; the Agent Bridge is the sole owner of the fcc-pi RPC process.
pub struct PiRpcClient {
    db: Arc<Database>,
    http: reqwest::Client,
    bridge: Arc<BridgeProcessManager>,
}

#[path = "bridge_identity.rs"]
mod bridge_identity;
use bridge_identity::BridgeEndpoint;
struct OwnedBridge {
    child: Child,
    owner_id: String,
    endpoint: Option<BridgeEndpoint>,
    #[cfg(windows)]
    job: crate::claude_code_job::WindowsJob,
}
#[derive(Default)]
pub struct BridgeProcessManager { child: AsyncMutex<Option<OwnedBridge>>, closing: AtomicBool }

impl BridgeEndpoint {
    fn from_state(state: &Value, owner_id: &str) -> Result<Self> {
        Self::new(state.get("port").and_then(Value::as_u64), state.get("token").and_then(Value::as_str), state.get("pid").and_then(Value::as_u64), state.get("ownerId").and_then(Value::as_str), owner_id).map_err(|error| anyhow!(error))
    }
}

impl BridgeProcessManager {
    async fn ensure_ready(&self, app: &AppHandle, http: &reqwest::Client) -> Result<BridgeEndpoint> {
        if self.closing.load(Ordering::SeqCst) { return Err(anyhow!("Desktop is shutting down")); }
        let mut owned = self.child.lock().await;
        if self.closing.load(Ordering::SeqCst) { return Err(anyhow!("Desktop is shutting down")); }
        let script = app.path().resolve("agentBridge.mjs", tauri::path::BaseDirectory::Resource)
            .context("Bundled Agent Bridge script is missing; rebuild CloudTools.")?;
        let state_path = PiRpcClient::state_path()?;
        let port = std::fs::read(&state_path).ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|s| s.get("port").and_then(Value::as_u64))
            .or_else(|| std::env::var("CLOUDTOOLS_BRIDGE_PORT").ok().and_then(|s| s.parse::<u64>().ok()))
            .unwrap_or(43127);
        let url = format!("http://127.0.0.1:{port}/health");
        if let Some(bridge) = owned.as_mut() {
            if bridge.child.try_wait()?.is_some() { *owned = None; }
        }
        if owned.is_none() {
            // Health is availability, not process ownership. Never adopt or stop another bridge.
            if http.get(&url).timeout(Duration::from_secs(2)).send().await.is_ok() {
                return Err(anyhow!("An unowned Agent Bridge endpoint is already running; close it through its owning application before connecting"));
            }
            let node = crate::pi_chats::configured_node_path().unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" }));
            let owner_id = uuid::Uuid::new_v4().to_string();
            #[cfg(windows)]
            let mut command = {
                let mut owner = Command::new(std::env::current_exe()?);
                owner.arg("--agent-bridge-process-owner").arg(&node);
                owner
            };
            #[cfg(not(windows))]
            let mut command = Command::new(node);
            command.arg(&script).env("CLOUDTOOLS_BRIDGE_OWNER_ID", &owner_id).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).current_dir(script.parent().unwrap_or_else(|| std::path::Path::new(".")));
            if let Some(local) = std::env::var_os("LOCALAPPDATA") { command.env("LOCALAPPDATA", local); }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x0800_0000).stdin(Stdio::piped());
            }
            let mut child = command.spawn().context("Could not start the shared Agent Bridge. Check the Pi/Node installation.")?;
            #[cfg(windows)]
            let job = {
                use std::os::windows::io::AsRawHandle;
                match crate::claude_code_job::WindowsJob::attach(child.as_raw_handle()) {
                    Ok(job) => job,
                    Err(_) => { let _ = child.kill(); return Err(anyhow!("Could not retain Agent Bridge process-tree ownership")); }
                }
            };
            #[cfg(windows)]
            {
                use std::io::Write;
                let mut gate = child.stdin.take().ok_or_else(|| anyhow!("Agent Bridge ownership gate is unavailable"))?;
                gate.write_all(&[1]).context("Agent Bridge ownership gate failed")?;
            }
            *owned = Some(OwnedBridge { child, owner_id, endpoint: None, #[cfg(windows)] job });
        }
        let deadline = tokio::time::Instant::now() + Duration::from_secs(50);
        loop {
            if self.closing.load(Ordering::SeqCst) { return Err(anyhow!("Desktop is shutting down")); }
            let bridge = owned.as_mut().ok_or_else(|| anyhow!("Agent Bridge ownership is missing"))?;
            if let Some(status) = bridge.child.try_wait()? { *owned = None; return Err(anyhow!("Agent Bridge exited during startup: {status}")); }
            let current_state = std::fs::read(&state_path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
            if bridge.endpoint.is_some() && current_state.is_none() { return Err(anyhow!("Agent Bridge state is missing or invalid; request was not submitted")); }
            if let Some(state) = current_state {
                    if state.get("ownerId").and_then(Value::as_str) == Some(bridge.owner_id.as_str()) {
                        let endpoint = BridgeEndpoint::from_state(&state, &bridge.owner_id)?;
                        if bridge.endpoint.as_ref().is_some_and(|pinned| !pinned.matches(&endpoint)) { return Err(anyhow!("Agent Bridge state changed; request was not submitted")); }
                        let health_url = format!("http://127.0.0.1:{}/health", endpoint.port);
                        if let Ok(response) = http.get(health_url).timeout(Duration::from_secs(2)).send().await {
                            if let Ok(health) = response.json::<Value>().await {
                                if endpoint.owns_health(health.get("pid").and_then(Value::as_u64), health.get("ownerId").and_then(Value::as_str), health.get("bridgeStatus").and_then(Value::as_str)) {
                                    bridge.endpoint = Some(endpoint.clone());
                                    return Ok(endpoint);
                                }
                            }
                        }
                    } else if bridge.endpoint.is_some() { return Err(anyhow!("Agent Bridge ownership changed; request was not submitted")); }
            }
            if tokio::time::Instant::now() >= deadline { return Err(anyhow!("Agent Bridge did not become ready within 50 seconds")); }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    }
    async fn shutdown_owned(&self) {
        self.closing.store(true, Ordering::SeqCst);
        let mut owned = self.child.lock().await;
        let Some(bridge) = owned.as_mut() else { return; };
        // Only the pinned endpoint can receive a graceful request. Missing/replaced state
        // uses the owned process tree; it never authorizes a request to a new endpoint.
        let current = PiRpcClient::state_path().ok().and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| BridgeEndpoint::from_state(&v, &bridge.owner_id).ok());
        if let Some(endpoint) = bridge.endpoint.as_ref().filter(|p| current.as_ref().is_some_and(|c| p.matches(c))) {
            let url = format!("http://127.0.0.1:{}/api/v1/shutdown", endpoint.port);
            let _ = reqwest::Client::new().post(url).bearer_auth(&endpoint.token).timeout(Duration::from_secs(2)).send().await;
            // Pi 8+3s, owned FCC 2+2s, HTTP drain 2s, plus scheduling headroom.
            let deadline = tokio::time::Instant::now() + Duration::from_secs(22);
            while tokio::time::Instant::now() < deadline {
                if bridge.child.try_wait().ok().flatten().is_some() { owned.take(); return; }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
        }
        #[cfg(windows)]
        bridge.job.terminate();
        #[cfg(not(windows))]
        let _ = bridge.child.kill();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < deadline {
            if bridge.child.try_wait().ok().flatten().is_some() { owned.take(); return; }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        // Retain the job/child until application exit if termination remains uncertain.
        // Dropping the job closes its kill-on-close tree handle; no unbounded wait here.
    }
}

impl PiRpcClient {
    pub fn begin_shutdown(&self) { self.bridge.closing.store(true, Ordering::SeqCst); }

    pub async fn shutdown_bridge(&self) { self.bridge.shutdown_owned().await; }

    pub fn new(db: Arc<Database>) -> Self {
        Self { db, http: reqwest::Client::new(), bridge: Arc::new(BridgeProcessManager::default()) }
    }

    fn state_path() -> Result<PathBuf> {
        let root = std::env::var("LOCALAPPDATA")
            .or_else(|_| std::env::var("USERPROFILE").map(|home| format!("{}\\AppData\\Local", home)))?;
        Ok(PathBuf::from(root).join("CloudTools").join("agent-bridge.json"))
    }

    async fn bridge_request(&self, app: &AppHandle, route: &str, method: reqwest::Method, body: Option<Value>) -> Result<Value> {
        let endpoint = self.bridge.ensure_ready(app, &self.http).await?;
        if self.bridge.closing.load(Ordering::SeqCst) { return Err(anyhow!("Desktop is shutting down; request was not submitted")); }
        let port = endpoint.port;
        let token = endpoint.token;
        let url = format!("http://127.0.0.1:{}{}", port, route);
        let mut request = self.http.request(method, url).bearer_auth(token);
        if let Some(payload) = body { request = request.json(&payload); }
        let response = request.timeout(Duration::from_secs(90)).send().await.context("Could not connect to the shared Agent Bridge")?;
        let status = response.status();
        let value: Value = response.json().await.context("Agent Bridge returned invalid JSON")?;
        if !status.is_success() {
            return Err(anyhow!(value.get("error").and_then(Value::as_str).unwrap_or("Agent Bridge request failed").to_string()));
        }
        Ok(value)
    }

    async fn live_state(&self, app: &AppHandle) -> Result<Value> {
        let state = self.bridge_request(app, "/api/v1/state", reqwest::Method::GET, None).await?;
        if state.get("status").and_then(Value::as_str) != Some("ready") {
            return Err(anyhow!(state.get("error").and_then(Value::as_str).unwrap_or("Shared Pi RPC is not ready").to_string()));
        }
        Ok(state)
    }

    fn as_session(state: &Value, project_id: Option<String>, account_id: Option<String>) -> Result<PiSession> {
        let session_id = state.get("sessionId").and_then(Value::as_str).filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Pi RPC has not reported its persistent session ID"))?;
        let workspace = state.get("workspacePath").and_then(Value::as_str).unwrap_or("").to_string();
        let running = state.pointer("/process/running").and_then(Value::as_bool).unwrap_or(false);
        let started_at = state.pointer("/process/startedAt").and_then(Value::as_i64)
            .map(|millis| millis / 1000);
        Ok(PiSession {
            id: session_id.to_string(),
            project_id,
            account_id,
            status: if running { SessionStatus::Running } else { SessionStatus::Error },
            workspace_path: workspace,
            started_at,
            ended_at: None,
            created_at: started_at.unwrap_or_else(|| chrono::Utc::now().timestamp()),
        })
    }

    pub async fn connect_chat(&self, app: &AppHandle, session_file: Option<String>, cwd: String, force: bool) -> Result<Value> {
        self.connect_chat_runtime(app, session_file, cwd, force, None).await
    }

    pub async fn connect_chat_runtime(&self, app: &AppHandle, session_file: Option<String>, cwd: String, force: bool, runtime: Option<String>) -> Result<Value> {
        if runtime.as_deref().is_some_and(|v| !["pi", "fcc"].contains(&v)) { return Err(anyhow!("Unsupported Pi runtime")); }
        if let Some(file) = session_file.as_deref() { crate::pi_chats::validate_session_path(file).map_err(|e| anyhow!(e))?; }
        self.bridge_request(app, "/api/v1/chat/connect", reqwest::Method::POST, Some(json!({
            "sessionFile": session_file,
            "cwd": cwd,
            "force": force,
            "runtime": runtime.unwrap_or_else(|| "auto".into()),
        }))).await
    }

    pub async fn chat_rpc(&self, app: &AppHandle, command: String, fields: Value) -> Result<Value> {
        self.bridge_request(app, "/api/v1/rpc", reqwest::Method::POST, Some(json!({ "command": command, "fields": fields }))).await
    }

    pub async fn restart_pi(&self, app: &AppHandle) -> Result<Value> {
        self.bridge_request(app, "/api/v1/restart", reqwest::Method::POST, Some(json!({}))).await
    }

    pub async fn chat_state(&self, app: &AppHandle) -> Result<Value> {
        self.bridge_request(app, "/api/v1/state", reqwest::Method::GET, None).await
    }

    pub async fn recent_chat_events(&self, app: &AppHandle, since: u64) -> Result<Value> {
        self.bridge_request(app, &format!("/api/v1/recent-events?since={since}"), reqwest::Method::GET, None).await
    }

    pub async fn create_session(&self, app: &AppHandle, workspace_path: String, project_id: Option<String>, account_id: Option<String>) -> Result<PiSession> {
        let workspace = std::fs::canonicalize(workspace_path.trim()).context("Choose an existing project folder")?;
        if !workspace.is_dir() { return Err(anyhow!("Workspace must be a directory")); }
        if let Some(ref id) = project_id {
            let connection = self.db.get_connection();
            let connection = connection.lock().map_err(|_| anyhow!("Database lock poisoned"))?;
            let registered: String = connection.query_row("SELECT workspace_path FROM projects WHERE id = ?1", [id], |row| row.get(0))?;
            if std::fs::canonicalize(registered)? != workspace { return Err(anyhow!("Project workspace does not match the selected folder")); }
        }
        self.connect_chat(app, None, workspace.to_string_lossy().into_owned(), false).await?;
        let state = self.live_state(app).await?;
        let session = Self::as_session(&state, project_id, account_id)?;
        let connection = self.db.get_connection();
        let connection = connection.lock().map_err(|_| anyhow!("Database lock poisoned"))?;
        connection.execute(
            "INSERT OR IGNORE INTO pi_sessions (id, project_id, account_id, status, workspace_path, started_at, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![session.id, session.project_id, session.account_id, session.status.to_string(), session.workspace_path, session.started_at, session.created_at],
        )?;
        Ok(session)
    }

    pub async fn start_pi_process(&self, app: &AppHandle, session_id: &str, _model: Option<String>) -> Result<()> {
        let state = self.live_state(app).await?;
        let current = state.get("sessionId").and_then(Value::as_str).unwrap_or("");
        if current != session_id {
            return Err(anyhow!("Refusing to start a duplicate Pi process. The shared live session is {}.", current));
        }
        // Already running: do not launch another fcc-pi process.
        Ok(())
    }

    pub async fn send_prompt(&self, app: &AppHandle, session_id: &str, prompt: String, _files: Option<Vec<String>>) -> Result<()> {
        let state = self.live_state(app).await?;
        let current = state.get("sessionId").and_then(Value::as_str).unwrap_or("");
        if current != session_id { return Err(anyhow!("Session ID does not match the shared live Pi session")); }
        let streaming = state.pointer("/state/isStreaming").and_then(Value::as_bool).unwrap_or(false);
        self.bridge_request(app, "/api/v1/prompt", reqwest::Method::POST, Some(json!({
            "message": prompt,
            "streamingBehavior": if streaming { Some("steer") } else { None },
        }))).await?;
        Ok(())
    }

    pub async fn abort_session(&self, app: &AppHandle, session_id: &str) -> Result<()> {
        let state = self.live_state(app).await?;
        let current = state.get("sessionId").and_then(Value::as_str).unwrap_or("");
        if current != session_id { return Err(anyhow!("Session ID does not match the shared live Pi session")); }
        self.bridge_request(app, "/api/v1/abort", reqwest::Method::POST, Some(json!({}))).await?;
        Ok(())
    }

    pub async fn get_session(&self, app: &AppHandle, session_id: &str) -> Result<Option<PiSession>> {
        let state = self.live_state(app).await?;
        if state.get("sessionId").and_then(Value::as_str) != Some(session_id) { return Ok(None); }
        Ok(Some(Self::as_session(&state, None, None)?))
    }

    /// Read existing bridge state only: opening overview screens must never spawn Pi.
    async fn passive_sessions(&self) -> Result<Vec<PiSession>> {
        if self.bridge.closing.load(Ordering::SeqCst) { return Ok(vec![]); }
        let mut owned = self.bridge.child.lock().await;
        let Some(bridge) = owned.as_mut() else { return Ok(vec![]); };
        if bridge.child.try_wait()?.is_some() { owned.take(); return Ok(vec![]); }
        let Some(endpoint) = bridge.endpoint.clone() else { return Ok(vec![]); };
        let Some(state) = Self::state_path().ok().and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return Ok(vec![]); };
        let Ok(current) = BridgeEndpoint::from_state(&state, &bridge.owner_id) else { return Ok(vec![]); };
        if !endpoint.matches(&current) || self.bridge.closing.load(Ordering::SeqCst) { return Ok(vec![]); }
        let port = endpoint.port;
        let token = endpoint.token;
        let response = match self.http.get(format!("http://127.0.0.1:{port}/api/v1/state"))
            .bearer_auth(token).timeout(Duration::from_secs(4)).send().await {
                Ok(r) if r.status().is_success() => r,
                _ => return Ok(vec![]),
            };
        let state: Value = response.json().await?;
        if state.get("status").and_then(Value::as_str) != Some("ready")
            || state.pointer("/process/running").and_then(Value::as_bool) != Some(true) { return Ok(vec![]); }
        Ok(vec![Self::as_session(&state, None, None)?])
    }

    pub async fn list_sessions(&self, _app: &AppHandle) -> Result<Vec<PiSession>> {
        self.passive_sessions().await
    }

    pub async fn get_active_sessions(&self, _app: &AppHandle) -> Result<Vec<PiSession>> {
        self.passive_sessions().await
    }
}
