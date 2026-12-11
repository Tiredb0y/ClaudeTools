//! Windows job ownership prevents orphaned Claude/MCP descendants if the app crashes.
use std::ffi::c_void;
#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    process_time: i64, job_time: i64, flags: u32, minimum_working_set: usize,
    maximum_working_set: usize, active_processes: u32, affinity: usize, priority: u32, scheduling: u32,
}
#[repr(C)]
#[derive(Default)]
struct ExtendedLimits { basic: BasicLimits, io: [u64; 6], process_memory: usize, job_memory: usize, peak_process_memory: usize, peak_job_memory: usize }
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> *mut c_void;
    fn SetInformationJobObject(job: *mut c_void, class: i32, info: *const c_void, size: u32) -> i32;
    fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
    fn TerminateJobObject(job: *mut c_void, exit_code: u32) -> i32;
    fn CloseHandle(handle: *mut c_void) -> i32;
}
// Store the opaque kernel handle as an integer. Kernel job operations are thread-safe.
pub struct WindowsJob(usize);
impl WindowsJob {
    pub fn attach(process: *mut c_void) -> Result<Self, String> {
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() { return Err("Could not create Claude Code process ownership job".into()); }
            let job = Self(handle as usize);
            let mut limits = ExtendedLimits::default();
            limits.basic.flags = 0x00002000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE; no breakaway.
            if SetInformationJobObject(handle, 9, &limits as *const _ as *const c_void, std::mem::size_of::<ExtendedLimits>() as u32) == 0 || AssignProcessToJobObject(handle, process) == 0 {
                return Err("Could not isolate Claude Code process ownership; host was not started".into());
            }
            Ok(job)
        }
    }
    pub fn terminate(&self) { unsafe { TerminateJobObject(self.0 as *mut c_void, 1); } }
}
impl Drop for WindowsJob { fn drop(&mut self) { unsafe { CloseHandle(self.0 as *mut c_void); } } }

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::windows::{io::AsRawHandle, process::CommandExt}, process::{Command, Stdio}, time::{Duration, Instant}, thread};
    #[test]
    fn owned_job_closure_terminates_real_child() {
        let mut child = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 120"]).creation_flags(0x08000000).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let job = match WindowsJob::attach(child.as_raw_handle()) { Ok(job) => job, Err(error) => { let _ = child.kill(); panic!("{error}"); } };
        assert!(child.try_wait().unwrap().is_none());
        drop(job);
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() && Instant::now() < deadline { thread::sleep(Duration::from_millis(30)); }
        let stopped = child.try_wait().unwrap().is_some();
        if !stopped { let _ = child.kill(); }
        assert!(stopped, "owned child survived closing its Windows job");
    }
}

