use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::{
    io::BufReader, path::PathBuf,
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex, TryLockError},
    thread, time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;
#[path = "maintenance_io.rs"]
mod maintenance_io;
#[path = "maintenance_child.rs"]
mod maintenance_child;
use maintenance_child::OwnedChild;
use maintenance_io::{read_bounded_line, Cancellation, MAX_RECORD_BYTES};
#[path = "maintenance_completion.rs"]
mod maintenance_completion;
use maintenance_completion::{Completion, ReaderEvent};

struct Job { id: String, worker: OwnedChild, cancellation: Option<Cancellation>, completion_pending: bool }

#[derive(Default)]
pub struct PiMaintenance { active: Mutex<Option<Job>>, closing: AtomicBool }

fn uncertain_events(job_id: &str, message: &str) -> [(&'static str, Value); 2] {
    [
        ("pi-maintenance-result", json!({"jobId":job_id,"record":{"type":"result","success":false,"status":"uncertain","message":message}})),
        ("pi-maintenance-exit", json!({"jobId":job_id,"code":null,"error":message})),
    ]
}

impl PiMaintenance {
    fn worker_path(app: &AppHandle) -> Result<PathBuf> {
        app.path().resolve("pi-maintenance.exe", tauri::path::BaseDirectory::Resource)
            .context("The bundled Pi maintenance service is missing. Rebuild the Windows installer.")
    }

    fn args(operation: &str, scope: &str, direct: bool) -> Result<Vec<String>> {
        if !["status", "install", "check", "update", "uninstall"].contains(&operation) {
            return Err(anyhow!("Unsupported Pi maintenance operation"));
        }
        if !["", "--models", "--extensions", "--all"].contains(&scope) {
            return Err(anyhow!("Unsupported Pi update scope"));
        }
        let agent = crate::pi_chats::configured_agent_dir();
        let sessions = crate::pi_chats::configured_session_root();
        let node = crate::pi_chats::configured_node_path().unwrap_or_default();
        let mut args = vec![operation.into(), "--agent-dir".into(), agent.to_string_lossy().into_owned(),
            "--session-dir".into(), sessions.to_string_lossy().into_owned(), "--node".into(), node.to_string_lossy().into_owned()];
        if !scope.is_empty() { args.push(format!("--scope={scope}")); }
        if direct { args.push("--direct".into()); }
        Ok(args)
    }

    fn refuse_closing(&self) -> Result<()> {
        if self.closing.load(Ordering::SeqCst) { return Err(anyhow!("Pi maintenance is shutting down; operation was not submitted")); }
        Ok(())
    }

    fn clear_confirmed_exit(active: &mut Option<Job>) -> Result<()> {
        if let Some(job) = active.as_mut() {
            if job.worker.try_wait()?.is_none() { return Err(anyhow!("A Pi maintenance operation is already running or its exit is uncertain")); }
            if job.completion_pending { return Err(anyhow!("Pi maintenance has exited but its final result is still being collected")); }
            active.take();
        }
        Ok(())
    }

    pub fn status(&self, app: &AppHandle) -> Result<Value> {
        self.refuse_closing()?;
        let mut active = self.active.lock().map_err(|_| anyhow!("Maintenance job lock poisoned"))?;
        self.refuse_closing()?;
        Self::clear_confirmed_exit(&mut active)?;
        let worker = OwnedChild::spawn(&Self::worker_path(app)?, &Self::args("status", "", false)?)
            .context("Could not start owned Pi installation discovery")?;
        *active = Some(Job { id: Uuid::new_v4().to_string(), worker, cancellation: None, completion_pending: false });
        let job = active.as_mut().ok_or_else(|| anyhow!("Maintenance discovery ownership is unavailable"))?;
        let captured = job.worker.capture_discovery(&self.closing);
        job.worker.terminate();
        let exited = matches!(job.worker.wait_until(Instant::now() + Duration::from_secs(3)), Ok(Some(_)));
        if exited { active.take(); }
        if !exited { return Err(anyhow!("Pi installation discovery exit is unconfirmed; outcome remains uncertain")); }
        let output = captured.context("Could not complete Pi installation discovery; outcome may be partial")?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("Pi installation discovery failed: {}", detail.lines().take(8).collect::<Vec<_>>().join(" ")));
        }
        let line = String::from_utf8_lossy(&output.stdout).lines().find(|line| !line.trim().is_empty())
            .ok_or_else(|| anyhow!("Pi installation service returned no status"))?.to_string();
        let value: Value = serde_json::from_str(&line).context("Pi installation service returned invalid JSON")?;
        if value.get("type").and_then(Value::as_str) != Some("status") { return Err(anyhow!("Pi installation service returned an unexpected response")); }
        Ok(value)
    }

    pub fn start(self: &Arc<Self>, app: AppHandle, job_id: String, operation: String, scope: String, direct: bool) -> Result<String> {
        let id = Uuid::parse_str(&job_id).context("Invalid maintenance job ID")?.to_string();
        self.refuse_closing()?;
        let mut active = self.active.lock().map_err(|_| anyhow!("Maintenance job lock poisoned"))?;
        self.refuse_closing()?;
        Self::clear_confirmed_exit(&mut active)?;
        let mut worker = OwnedChild::spawn(&Self::worker_path(&app)?, &Self::args(&operation, &scope, direct)?)
            .context("Could not start the owned Pi maintenance service; outcome may be partial")?;
        let stdin = worker.child.stdin.take().ok_or_else(|| anyhow!("Maintenance service input is unavailable; outcome remains uncertain"))?;
        let stdout = worker.child.stdout.take().ok_or_else(|| anyhow!("Maintenance service output is unavailable; outcome remains uncertain"))?;
        let stderr = worker.child.stderr.take().ok_or_else(|| anyhow!("Maintenance service diagnostics are unavailable; outcome remains uncertain"))?;
        let cancellation = Cancellation::spawn(stdin).context("Could not prepare maintenance cancellation; outcome may be partial")?;
        *active = Some(Job { id: id.clone(), worker, cancellation: Some(cancellation), completion_pending: true });
        let (reader_sender, reader_receiver) = std::sync::mpsc::channel();
        let output_sender = reader_sender.clone();
        let output_app = app.clone(); let output_id = id.clone();
        let output_started = thread::Builder::new().name("pi-maintenance-output".into()).spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut result = None; let mut failed = false; let mut logs = 0usize;
            loop {
                let line = match read_bounded_line(&mut reader, MAX_RECORD_BYTES) {
                    Ok(Some(line)) => line, Ok(None) => break,
                    Err(_) => { failed = true; break; }
                };
                let record = match serde_json::from_str::<Value>(&line) {
                    Ok(record) => record, Err(_) => { failed = true; break; }
                };
                match record.get("type").and_then(Value::as_str) {
                    Some("result") if result.is_none() && record.get("success").and_then(Value::as_bool).is_some() => result = Some(record),
                    Some("log") => {
                        let Some(message) = record.get("message").and_then(Value::as_str) else { failed = true; break; };
                        if logs < 1000 {
                            let _ = output_app.emit("pi-maintenance-log", json!({"jobId":output_id,"message":message.chars().take(2000).collect::<String>()}));
                        }
                        logs = logs.saturating_add(1);
                    }
                    _ => { failed = true; break; }
                }
            }
            // The monitor publishes one result, before exit, after both readers finish.
            let _ = output_sender.send(ReaderEvent::Output { result, failed });
        });
        if let Err(error) = output_started {
            if let Some(job) = active.as_mut() { job.worker.terminate(); job.completion_pending = false; }
            return Err(anyhow!("Could not monitor maintenance output; outcome remains uncertain: {error}"));
        }
        let error_app = app.clone(); let error_id = id.clone();
        let error_started = thread::Builder::new().name("pi-maintenance-diagnostics".into()).spawn(move || {
            let mut reader = BufReader::new(stderr); let mut records = 0usize; let mut failed = false;
            loop {
                match read_bounded_line(&mut reader, MAX_RECORD_BYTES) {
                    Ok(Some(line)) => {
                        if records < 1000 && !line.trim().is_empty() {
                            let _ = error_app.emit("pi-maintenance-log", json!({"jobId":error_id,"message":line.chars().take(2000).collect::<String>()}));
                        }
                        records = records.saturating_add(1);
                    }
                    Ok(None) => break,
                    Err(_) => {
                        failed = true;
                        let _ = error_app.emit("pi-maintenance-log", json!({"jobId":error_id,"message":"Maintenance diagnostics exceeded their bounded protocol; outcome remains uncertain"}));
                        break;
                    }
                }
            }
            let _ = reader_sender.send(ReaderEvent::Diagnostics { failed });
        });
        if let Err(error) = error_started {
            if let Some(job) = active.as_mut() { job.worker.terminate(); job.completion_pending = false; }
            return Err(anyhow!("Could not monitor maintenance diagnostics; outcome remains uncertain: {error}"));
        }
        let monitor = Arc::clone(self); let monitor_app = app.clone(); let monitor_id = id.clone();
        let monitor_started = thread::Builder::new().name("pi-maintenance-monitor".into()).spawn(move || {
            let mut protocol_stopped = false;
            let mut completion = Completion::default();
            let mut root_exit = None;
            let mut drain_deadline = None;
            loop {
                thread::sleep(Duration::from_millis(if root_exit.is_some() { 25 } else { 250 }));
                while let Ok(event) = reader_receiver.try_recv() { completion.observe(event); }
                let mut jobs = match monitor.active.lock() {
                    Ok(guard) => guard,
                    Err(_) => {
                        for (event, payload) in uncertain_events(&monitor_id, "Maintenance ownership lock failed; outcome remains uncertain") { let _ = monitor_app.emit(event, payload); }
                        break;
                    }
                };
                let Some(job) = jobs.as_mut().filter(|job| job.id == monitor_id) else { break };
                if !protocol_stopped && completion.failed() { job.worker.terminate(); protocol_stopped = true; }
                if root_exit.is_none() {
                    match job.worker.try_wait() {
                        Ok(Some(status)) => {
                            // Release descendants holding pipes before the bounded drain.
                            job.worker.terminate();
                            root_exit = Some(status);
                            drain_deadline = Some(Instant::now() + Duration::from_secs(2));
                        }
                        Ok(None) => {}
                        Err(_) => {
                            job.worker.terminate();
                            job.completion_pending = false;
                            for (event, payload) in uncertain_events(&monitor_id, "Maintenance exit could not be observed; ownership retained and outcome remains uncertain") { let _ = monitor_app.emit(event, payload); }
                            break;
                        }
                    }
                }
                if let Some(status) = root_exit {
                    if completion.ready() || drain_deadline.is_some_and(|deadline| Instant::now() >= deadline) {
                        let (record, error) = match completion.finish(status.success(), |record: &Value| record.get("success").and_then(Value::as_bool) == Some(true)) {
                            Ok(record) => (record, None),
                            Err(message) => (json!({"type":"result","success":false,"status":"uncertain","message":message}), Some(message)),
                        };
                        jobs.take();
                        let _ = monitor_app.emit("pi-maintenance-result", json!({"jobId":monitor_id,"record":record}));
                        let _ = monitor_app.emit("pi-maintenance-exit", json!({"jobId":monitor_id,"code":status.code(),"error":error}));
                        break;
                    }
                }
            }
        });
        if let Err(error) = monitor_started {
            if let Some(job) = active.as_mut() { job.worker.terminate(); job.completion_pending = false; }
            return Err(anyhow!("Could not start maintenance exit monitoring; outcome remains uncertain: {error}"));
        }
        Ok(id)
    }

    pub fn cancel(&self, id: String) -> Result<()> {
        self.refuse_closing()?;
        let mut active = self.active.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => anyhow!("Pi maintenance ownership is busy; cancellation was not queued. Retry after discovery or startup finishes"),
            TryLockError::Poisoned(_) => anyhow!("Maintenance job lock poisoned"),
        })?;
        self.refuse_closing()?;
        let job = active.as_mut().filter(|job| job.id == id).ok_or_else(|| anyhow!("Maintenance job is no longer running"))?;
        job.cancellation.as_mut().ok_or_else(|| anyhow!("No cancellable maintenance operation is running"))?
            .request().context("Could not queue cancellation to the Pi installer")
    }

    pub fn begin_shutdown(&self) { self.closing.store(true, Ordering::SeqCst); }

    pub fn shutdown(&self) {
        self.begin_shutdown();
        let lock_deadline = Instant::now() + Duration::from_secs(3);
        let mut active = loop {
            match self.active.try_lock() {
                Ok(active) => break active,
                Err(TryLockError::WouldBlock) if Instant::now() < lock_deadline => thread::sleep(Duration::from_millis(25)),
                _ => { eprintln!("Pi maintenance shutdown could not acquire ownership; outcome remains uncertain"); return; }
            }
        };
        let Some(job) = active.as_mut() else { return; };
        if let Some(cancel) = job.cancellation.as_mut() { let _ = cancel.request(); }
        let mut exited = matches!(job.worker.wait_until(Instant::now() + Duration::from_secs(5)), Ok(Some(_)));
        if !exited {
            job.worker.terminate();
            exited = matches!(job.worker.wait_until(Instant::now() + Duration::from_secs(3)), Ok(Some(_)));
        }
        if exited { active.take(); }
        else { eprintln!("Pi maintenance worker did not exit; ownership retained and outcome remains uncertain"); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_admission_is_permanent_and_cancel_is_refused() {
        let manager = PiMaintenance::default();
        assert!(manager.refuse_closing().is_ok());
        manager.begin_shutdown();
        manager.begin_shutdown();
        assert!(manager.refuse_closing().is_err());
        assert!(manager.cancel("fixture-job".into()).unwrap_err().to_string().contains("shutting down"));
    }

    #[test]
    fn cancellation_does_not_wait_for_the_discovery_or_startup_mutex() {
        let manager = PiMaintenance::default();
        let _held = manager.active.lock().unwrap();
        assert!(manager.cancel("fixture-job".into()).unwrap_err().to_string().contains("busy"));
    }

    #[test]
    fn cancellation_without_an_owned_job_is_refused() {
        assert!(PiMaintenance::default().cancel("fixture-job".into()).unwrap_err().to_string().contains("no longer running"));
    }

    #[test]
    fn cancellation_refuses_a_poisoned_ownership_lock() {
        let manager = Arc::new(PiMaintenance::default());
        let poison = Arc::clone(&manager);
        let _ = thread::spawn(move || { let _held = poison.active.lock().unwrap(); panic!("fixture poison"); }).join();
        assert!(manager.cancel("fixture-job".into()).unwrap_err().to_string().contains("poisoned"));
    }

    #[test]
    fn uncertain_terminal_events_publish_failure_before_exit() {
        let events = uncertain_events("fixture-job", "outcome remains uncertain");
        assert_eq!(events[0].0, "pi-maintenance-result");
        assert_eq!(events[0].1["jobId"], "fixture-job");
        assert_eq!(events[0].1["record"]["success"], false);
        assert_eq!(events[0].1["record"]["status"], "uncertain");
        assert_eq!(events[1].0, "pi-maintenance-exit");
        assert_eq!(events[1].1["jobId"], "fixture-job");
        assert!(events[1].1["code"].is_null());
        assert_eq!(events[1].1["error"], "outcome remains uncertain");
    }

    #[test]
    fn invalid_operation_is_rejected_before_configuration_or_launch() {
        assert!(PiMaintenance::args("invalid", "", false).unwrap_err().to_string().contains("Unsupported Pi maintenance operation"));
    }

    #[test]
    fn invalid_update_scope_is_rejected_before_configuration_or_launch() {
        assert!(PiMaintenance::args("update", "--arbitrary", false).unwrap_err().to_string().contains("Unsupported Pi update scope"));
    }
}
