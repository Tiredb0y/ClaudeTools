//! Maintenance child ownership and bounded discovery capture; no global PID lookup.
use std::{io::{self, Write}, path::Path, process::{Child, Command, ExitStatus, Output, Stdio},
    sync::{atomic::{AtomicBool, Ordering}, mpsc}, thread, time::{Duration, Instant}};
use super::maintenance_io::read_bounded_output;

pub struct OwnedChild {
    pub child: Child,
    #[cfg(windows)]
    job: crate::claude_code_job::WindowsJob,
}

impl OwnedChild {
    pub fn spawn(executable: &Path, args: &[String]) -> io::Result<Self> {
        #[cfg(windows)]
        let mut command = {
            use std::os::windows::process::CommandExt;
            let mut command = Command::new(std::env::current_exe()?);
            command.arg("--cloudtools-process-owner").arg(executable).args(args).creation_flags(0x08000000);
            command
        };
        #[cfg(not(windows))]
        let mut command = { let mut command = Command::new(executable); command.args(args); command };
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        #[cfg(windows)]
        let job = {
            use std::os::windows::io::AsRawHandle;
            match crate::claude_code_job::WindowsJob::attach(child.as_raw_handle()) {
                Ok(job) => job,
                Err(_) => {
                    let _ = child.kill();
                    return Err(io::Error::other("Could not retain Pi maintenance process-tree ownership; worker was not released"));
                }
            }
        };
        #[allow(unused_mut)]
        let mut owned = Self { child, #[cfg(windows)] job };
        #[cfg(windows)]
        {
            let mut input = owned.child.stdin.take().ok_or_else(|| io::Error::other("Maintenance ownership gate is unavailable"))?;
            let (sender, receiver) = mpsc::sync_channel(1);
            thread::Builder::new().name("pi-maintenance-gate".into()).spawn(move || {
                let result = input.write_all(&[1]).map(|_| input);
                let _ = sender.send(result);
            })?;
            let input = receiver.recv_timeout(Duration::from_secs(2))
                .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Maintenance ownership gate was not acknowledged; outcome remains uncertain"))??;
            owned.child.stdin = Some(input);
        }
        Ok(owned)
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> { self.child.try_wait() }

    pub fn terminate(&mut self) {
        #[cfg(windows)]
        self.job.terminate();
        let _ = self.child.kill();
    }

    pub fn wait_until(&mut self, deadline: Instant) -> io::Result<Option<ExitStatus>> {
        loop {
            if let Some(status) = self.try_wait()? { return Ok(Some(status)); }
            if Instant::now() >= deadline { return Ok(None); }
            thread::sleep(Duration::from_millis(25));
        }
    }

    pub fn capture_discovery(&mut self, closing: &AtomicBool) -> io::Result<Output> {
        let stdout = self.child.stdout.take().ok_or_else(|| io::Error::other("Maintenance discovery output is unavailable"))?;
        let stderr = self.child.stderr.take().ok_or_else(|| io::Error::other("Maintenance discovery diagnostics are unavailable"))?;
        // Status takes no commands. Closing stdin cannot replay an operation.
        self.child.stdin.take();
        let (sender, receiver) = mpsc::channel();
        let output_sender = sender.clone();
        thread::Builder::new().name("pi-discovery-output".into()).spawn(move || {
            let result = read_bounded_output(&mut {stdout}, 65_536);
            let _ = output_sender.send((true, result));
        })?;
        thread::Builder::new().name("pi-discovery-diagnostics".into()).spawn(move || {
            let result = read_bounded_output(&mut {stderr}, 16_384);
            let _ = sender.send((false, result));
        })?;
        let mut out = None; let mut err = None;
        let deadline = Instant::now() + Duration::from_secs(8);
        let status = loop {
            if closing.load(Ordering::SeqCst) { return Err(io::Error::new(io::ErrorKind::Interrupted, "Maintenance discovery is shutting down")); }
            while let Ok((is_output, result)) = receiver.try_recv() {
                if is_output { out = Some(result?); } else { err = Some(result?); }
            }
            if let Some(status) = self.try_wait()? { break status; }
            if Instant::now() >= deadline { return Err(io::Error::new(io::ErrorKind::TimedOut, "Pi installation discovery exceeded its deadline; outcome remains uncertain")); }
            thread::sleep(Duration::from_millis(25));
        };
        // Root completion does not authorize retaining its descendants or pipe handles.
        self.terminate();
        let drain_deadline = Instant::now() + Duration::from_secs(2);
        while out.is_none() || err.is_none() {
            let remaining = drain_deadline.saturating_duration_since(Instant::now());
            let (is_output, result) = receiver.recv_timeout(remaining)
                .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Maintenance discovery pipes did not close; outcome remains uncertain"))?;
            if is_output { out = Some(result?); } else { err = Some(result?); }
        }
        Ok(Output { status, stdout: out.unwrap_or_default(), stderr: err.unwrap_or_default() })
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) { self.terminate(); }
}
