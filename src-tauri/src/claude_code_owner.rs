//! A short-lived owner for Claude CLI/probe and Agent Bridge process trees on Windows.
//! Join a nested kill-on-close job BEFORE spawning any runtime descendants.
#[cfg(windows)]
#[path = "process_owner_gate.rs"]
mod process_owner_gate;
#[cfg(windows)]
pub fn run_if_requested() {
    use std::{os::windows::process::CommandExt, process::{Command, Stdio}};
    let mut args = std::env::args_os().skip(1);
    let mode = args.next();
    let gated = mode.as_deref() == Some(std::ffi::OsStr::new("--agent-bridge-process-owner")) || mode.as_deref() == Some(std::ffi::OsStr::new("--cloudtools-process-owner"));
    if !gated && mode.as_deref() != Some(std::ffi::OsStr::new("--claude-code-process-owner")) { return; }
    let Some(executable) = args.next() else { std::process::exit(72); };
    // GetCurrentProcess's documented pseudo-handle avoids opening another process.
    let job = match crate::claude_code_job::WindowsJob::attach(-1isize as *mut std::ffi::c_void) {
        Ok(job) => job,
        Err(_) => std::process::exit(73),
    };
    if gated {
        // The parent releases this gate only after retaining its own job handle.
        // Parent death before that point closes stdin: no runtime descendant starts.
        if process_owner_gate::read_stdin_release().is_err() { std::process::exit(75); }
    }
    let code = Command::new(executable).args(args)
        .creation_flags(0x08000000)
        .stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit())
        .status().map(|status| status.code().unwrap_or(74)).unwrap_or(72);
    // Exit closes this sole job handle and kills any remaining MCP/shell descendants.
    // Dropping it early would terminate the owner before propagating the CLI status.
    std::mem::forget(job);
    std::process::exit(code);
}
#[cfg(not(windows))]
pub fn run_if_requested() {}
