//! Isolated Claude Code host owner. No Pi/Bridge lifecycle is managed here.
use std::{collections::HashMap, path::PathBuf, process::Stdio, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::Duration};
use serde_json::{Value, json};
use tauri::Manager;
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::{Child, ChildStdin, Command}, sync::{Mutex as AsyncMutex, oneshot}};

type Reply = oneshot::Sender<Result<Value, String>>;
// A faulty host cannot grow the native JSONL reader without bound.
async fn host_line(reader: &mut BufReader<tokio::process::ChildStdout>) -> std::io::Result<Option<String>> {
    let mut line = Vec::new();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() { return if line.is_empty() { Ok(None) } else { String::from_utf8(line).map(Some).map_err(std::io::Error::other) }; }
        let count = available.iter().position(|byte| *byte == b'\n').map(|index| index + 1).unwrap_or(available.len());
        if line.len() + count > 4_000_000 { return Err(std::io::Error::other("Claude Code host exceeded protocol limit")); }
        line.extend_from_slice(&available[..count]);
        let complete = available[count - 1] == b'\n';
        reader.consume(count);
        if complete { return String::from_utf8(line).map(Some).map_err(std::io::Error::other); }
    }
}
struct Host {
    child: Child,
    stdin: ChildStdin,
    pending: Arc<Mutex<HashMap<String, Reply>>>,
    #[cfg(windows)]
    _job: Arc<crate::claude_code_job::WindowsJob>,
}
#[derive(Default)]
pub struct ClaudeCodeAdapter {
    host: AsyncMutex<Option<Host>>,
    closing: AtomicBool,
}
impl ClaudeCodeAdapter {
    pub async fn request(&self, app: &tauri::AppHandle, action: String, input: Value) -> Result<Value, String> {
        if !["snapshot", "probe", "configure", "create", "select", "send", "approve", "cancel", "shutdown"].contains(&action.as_str()) {
            return Err("Unsupported Claude Code command".into());
        }
        if self.closing.load(Ordering::SeqCst) && action != "shutdown" { return Err("Application is shutting down".into()); }
        let mut guard = self.host.lock().await;
        if self.closing.load(Ordering::SeqCst) && action != "shutdown" { return Err("Application is shutting down".into()); }
        let exited = guard.as_mut().map(|host| !matches!(host.child.try_wait(), Ok(None))).unwrap_or(true);
        if exited {
            guard.take();
            if action == "shutdown" { return Ok(json!({"stopped":true})); }
            let script = app.path().resolve("claude-code/claudeCodeHost.mjs", tauri::path::BaseDirectory::Resource).map_err(|_| "Missing Claude Code runtime resources")?;
            let node = crate::pi_chats::configured_node_path().unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" }));
            #[cfg(windows)]
            let mut command = {
                let mut owned = Command::new(std::env::current_exe().map_err(|_| "Could not resolve the Claude Code process owner")?);
                owned.arg("--cloudtools-process-owner").arg(node);
                owned
            };
            #[cfg(not(windows))]
            let mut command = Command::new(node);
            command.arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
            command.env("CLOUDTOOLS_CLAUDE_OWNER", std::env::current_exe().map_err(|_| "Could not resolve the Claude Code process owner")?);
            #[cfg(windows)] { command.creation_flags(0x08000000); }
            let mut child = command.spawn().map_err(|_| "Could not start the Claude Code host; check Node and runtime resources")?;
            #[cfg(windows)]
            let job = match crate::claude_code_job::WindowsJob::attach(child.raw_handle().ok_or("Missing host process handle")?) {
                Ok(job) => Arc::new(job),
                Err(error) => { let _ = child.start_kill(); return Err(error); }
            };
            #[cfg(windows)]
            {
                let gate = child.stdin.as_mut().ok_or("Missing host ownership gate")?;
                if !matches!(tokio::time::timeout(Duration::from_secs(2), gate.write_all(&[1])).await, Ok(Ok(()))) {
                    return Err("Could not release the owned Claude Code host".into());
                }
            }
            let stdin = child.stdin.take().ok_or("Missing host input")?;
            let stdout = child.stdout.take().ok_or("Missing host output")?;
            let pending: Arc<Mutex<HashMap<String, Reply>>> = Arc::new(Mutex::new(HashMap::new()));
            let reader_pending = pending.clone();
            #[cfg(windows)]
            let reader_job = job.clone();
            tauri::async_runtime::spawn(async move {
                let mut reader = BufReader::new(stdout);
                while let Ok(Some(line)) = host_line(&mut reader).await {
                    if let Ok(value) = serde_json::from_str::<Value>(&line) {
                        if let Some(id) = value["id"].as_str() {
                            if let Some(sender) = reader_pending.lock().unwrap().remove(id) {
                                let result = if let Some(error) = value["error"].as_str() { Err(error.to_owned()) } else { Ok(value["result"].clone()) };
                                let _ = sender.send(result);
                            }
                        }
                    }
                }
                #[cfg(windows)]
                reader_job.terminate();
                for (_, sender) in reader_pending.lock().unwrap().drain() {
                    let _ = sender.send(Err("Claude Code host exited; outcome may be partial. Reconnect without replaying the prompt.".into()));
                }
            });
            *guard = Some(Host { child, stdin, pending, #[cfg(windows)] _job: job });
        }
        let host = guard.as_mut().ok_or("Claude Code host unavailable")?;
        let id = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = oneshot::channel();
        host.pending.lock().unwrap().insert(id.clone(), sender);
        let pending = host.pending.clone();
        let line = format!("{}\n", json!({"id":id,"action":action,"input":input}));
        if line.len() > 6 * 1024 * 1024 {
            pending.lock().unwrap().remove(&id);
            return Err("Claude Code request exceeds the protocol limit".into());
        }
        if !matches!(tokio::time::timeout(Duration::from_secs(3), host.stdin.write_all(line.as_bytes())).await, Ok(Ok(()))) {
            pending.lock().unwrap().remove(&id);
            #[cfg(windows)]
            host._job.terminate();
            let _ = host.child.start_kill();
            return Err("Claude Code host input was not acknowledged; outcome may be partial. Reconnect without replaying the prompt.".into());
        }
        drop(guard);
        match tokio::time::timeout(Duration::from_secs(45), receiver).await {
            Ok(Ok(result)) => result,
            _ => { pending.lock().unwrap().remove(&id); Err("Claude Code host did not acknowledge the request. Outcome unknown; do not automatically resend.".into()) }
        }
    }
    pub async fn shutdown(&self, app: &tauri::AppHandle) {
        self.closing.store(true, Ordering::SeqCst);
        let _ = tokio::time::timeout(Duration::from_secs(5), self.request(app, "shutdown".into(), json!({}))).await;
        let Ok(mut guard) = tokio::time::timeout(Duration::from_secs(3), self.host.lock()).await else {
            eprintln!("Claude Code shutdown could not acquire ownership; outcome remains uncertain");
            return;
        };
        if let Some(mut host) = guard.take() {
            let stopped = matches!(tokio::time::timeout(Duration::from_secs(3), host.child.wait()).await, Ok(Ok(_)));
            #[cfg(windows)]
            host._job.terminate();
            if !stopped {
                let _ = host.child.start_kill();
                if !matches!(tokio::time::timeout(Duration::from_secs(3), host.child.wait()).await, Ok(Ok(_))) {
                    *guard = Some(host);
                    eprintln!("Claude Code host did not exit; outcome remains uncertain");
                }
            }
        }
    }
}
