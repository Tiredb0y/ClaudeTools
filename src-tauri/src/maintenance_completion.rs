//! A result is publishable only after both bounded protocol readers finish.
//! Kept independent of Tauri so exit/reader permutations can be tested directly.
#[derive(Debug)]
pub enum ReaderEvent<T> {
    Output { result: Option<T>, failed: bool },
    Diagnostics { failed: bool },
}

pub struct Completion<T> {
    output_done: bool,
    diagnostics_done: bool,
    failed: bool,
    result: Option<T>,
}

impl<T> Default for Completion<T> {
    fn default() -> Self {
        Self { output_done: false, diagnostics_done: false, failed: false, result: None }
    }
}

impl<T> Completion<T> {
    pub fn observe(&mut self, event: ReaderEvent<T>) {
        match event {
            ReaderEvent::Output { result, failed } => {
                self.failed |= self.output_done || failed;
                if !self.output_done { self.result = result; }
                self.output_done = true;
            }
            ReaderEvent::Diagnostics { failed } => {
                self.failed |= self.diagnostics_done || failed;
                self.diagnostics_done = true;
            }
        }
    }

    pub fn ready(&self) -> bool { self.output_done && self.diagnostics_done }
    pub fn failed(&self) -> bool { self.failed }

    pub fn finish(self, exit_success: bool, result_success: impl FnOnce(&T) -> bool) -> Result<T, &'static str> {
        if !self.ready() { return Err("Maintenance output did not finish before its deadline; outcome remains uncertain"); }
        if self.failed { return Err("Maintenance output failed its bounded protocol; outcome remains uncertain"); }
        let result = self.result.ok_or("Maintenance service exited without a final result; outcome remains uncertain")?;
        if !exit_success && result_success(&result) { return Err("Maintenance reported success but its process failed; outcome remains uncertain"); }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn output(value: Option<bool>, failed: bool) -> ReaderEvent<bool> { ReaderEvent::Output { result: value, failed } }
    fn diagnostics(failed: bool) -> ReaderEvent<bool> { ReaderEvent::Diagnostics { failed } }
    fn complete(value: Option<bool>) -> Completion<bool> {
        let mut state = Completion::default(); state.observe(output(value, false)); state.observe(diagnostics(false)); state
    }
    #[test]
    fn stdout_before_stderr_preserves_the_result() {
        let mut state = Completion::default(); state.observe(output(Some(true), false));
        assert!(!state.ready()); state.observe(diagnostics(false)); assert_eq!(state.finish(true, |v| *v), Ok(true));
    }
    #[test]
    fn stderr_before_stdout_preserves_the_result() {
        let mut state = Completion::default(); state.observe(diagnostics(false));
        assert!(!state.ready()); state.observe(output(Some(true), false)); assert_eq!(state.finish(true, |v| *v), Ok(true));
    }
    #[test]
    fn root_exit_without_readers_cannot_publish_success() {
        assert!(Completion::<bool>::default().finish(true, |v| *v).is_err());
    }
    #[test]
    fn root_exit_before_late_output_can_wait_and_preserve_result() {
        let mut state = Completion::default(); state.observe(diagnostics(false));
        assert!(!state.ready()); state.observe(output(Some(true), false)); assert_eq!(state.finish(true, |v| *v), Ok(true));
    }
    #[test]
    fn missing_stdout_or_stderr_cannot_publish_success() {
        for event in [output(Some(true), false), diagnostics(false)] {
            let mut state=Completion::default(); state.observe(event); assert!(state.finish(true, |v| *v).is_err());
        }
    }
    #[test]
    fn successful_exit_requires_a_final_result() { assert!(complete(None).finish(true, |v| *v).is_err()); }
    #[test]
    fn failed_exit_cannot_publish_reported_success() { assert!(complete(Some(true)).finish(false, |v| *v).is_err()); }
    #[test]
    fn genuine_worker_failure_is_preserved_with_nonzero_exit() { assert_eq!(complete(Some(false)).finish(false, |v| *v), Ok(false)); }
    #[test]
    fn genuine_worker_failure_is_preserved_even_with_zero_exit() { assert_eq!(complete(Some(false)).finish(true, |v| *v), Ok(false)); }
    #[test]
    fn output_failure_overrides_an_apparent_success() {
        let mut state=Completion::default(); state.observe(output(Some(true), true)); state.observe(diagnostics(false));
        assert!(state.failed()); assert!(state.finish(true, |v| *v).is_err());
    }
    #[test]
    fn diagnostics_failure_overrides_an_apparent_success() {
        let mut state=complete(Some(true)); state.observe(diagnostics(true)); assert!(state.finish(true, |v| *v).is_err());
    }
    #[test]
    fn duplicate_output_completion_is_rejected() {
        let mut state=complete(Some(true)); state.observe(output(Some(false), false)); assert!(state.finish(true, |v| *v).is_err());
    }
    #[test]
    fn duplicate_diagnostics_completion_is_rejected() {
        let mut state=complete(Some(true)); state.observe(diagnostics(false)); assert!(state.finish(true, |v| *v).is_err());
    }
    #[test]
    fn reader_threads_can_complete_in_either_channel_order() {
        use std::sync::mpsc;
        let (tx,rx)=mpsc::channel(); let err=tx.clone();
        let output=std::thread::spawn(move || tx.send(output(Some(true),false)).unwrap());
        let diagnostics=std::thread::spawn(move || err.send(diagnostics(false)).unwrap());
        let mut state=Completion::default();
        for _ in 0..2 { state.observe(rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap()); }
        output.join().unwrap(); diagnostics.join().unwrap(); assert_eq!(state.finish(true, |v| *v), Ok(true));
    }
}
