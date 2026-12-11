//! Bounded maintenance protocol reads and nonblocking cancellation admission.
use std::io::{self, BufRead, Read, Write};
use std::sync::mpsc::{self, SyncSender, TrySendError};

pub const CANCEL_RECORD: &[u8] = b"{\"cancel\":true}\n";
pub const MAX_RECORD_BYTES: usize = 16_384;

pub fn read_bounded_line(reader: &mut impl BufRead, limit: usize) -> io::Result<Option<String>> {
    let cap = limit.checked_add(3).ok_or(io::ErrorKind::InvalidInput)?;
    let mut bytes = Vec::with_capacity(cap.min(1024));
    let count = reader.take(cap as u64).read_until(b'\n', &mut bytes)?;
    if count == 0 { return Ok(None); }
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
        if bytes.last() == Some(&b'\r') { bytes.pop(); }
    }
    if bytes.len() > limit {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Maintenance record exceeded its byte limit"));
    }
    String::from_utf8(bytes).map(Some).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Maintenance record is not UTF-8"))
}

pub fn read_bounded_output(reader: &mut impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let cap = limit.checked_add(1).ok_or(io::ErrorKind::InvalidInput)?;
    let mut bytes = Vec::with_capacity(cap.min(1024));
    reader.take(cap as u64).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Maintenance discovery output exceeded its byte limit"));
    }
    Ok(bytes)
}

pub struct Cancellation {
    sender: SyncSender<()>,
    requested: bool,
}

impl Cancellation {
    pub fn spawn(mut writer: impl Write + Send + 'static) -> io::Result<Self> {
        let (sender, receiver) = mpsc::sync_channel(1);
        std::thread::Builder::new().name("pi-maintenance-cancel".into()).spawn(move || {
            if receiver.recv().is_ok() {
                // This writer owns stdin. A blocked OS write never holds the
                // maintenance state lock or blocks cancellation/shutdown callers.
                // Admission means queued, not acknowledged or completed.
                let _ = writer.write_all(CANCEL_RECORD).and_then(|_| writer.flush());
            }
        })?;
        Ok(Self { sender, requested: false })
    }

    pub fn request(&mut self) -> io::Result<()> {
        if self.requested { return Ok(()); }
        match self.sender.try_send(()) {
            Ok(()) | Err(TrySendError::Full(())) => { self.requested = true; Ok(()) }
            Err(TrySendError::Disconnected(())) => Err(io::Error::new(io::ErrorKind::BrokenPipe, "Maintenance cancellation writer is unavailable; outcome remains uncertain")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Cursor};
    use std::time::Duration;

    #[test]
    fn exact_unicode_whitespace_and_empty_lines() {
        let mut reader = Cursor::new(" \tسلام — متن  \r\n\nپایان\t ".as_bytes());
        assert_eq!(read_bounded_line(&mut reader, 100).unwrap().as_deref(), Some(" \tسلام — متن  "));
        assert_eq!(read_bounded_line(&mut reader, 100).unwrap().as_deref(), Some(""));
        assert_eq!(read_bounded_line(&mut reader, 100).unwrap().as_deref(), Some("پایان\t "));
        assert!(read_bounded_line(&mut reader, 100).unwrap().is_none());
    }
    #[test]
    fn accepts_exact_content_limit_with_crlf() {
        assert_eq!(read_bounded_line(&mut Cursor::new(b"abcd\r\n"), 4).unwrap().as_deref(), Some("abcd"));
    }
    #[test]
    fn rejects_oversized_terminated_and_unterminated_lines() {
        for input in [b"abcde\n".as_slice(), b"abcde".as_slice()] {
            assert_eq!(read_bounded_line(&mut Cursor::new(input), 4).unwrap_err().kind(), io::ErrorKind::InvalidData);
        }
    }
    #[test]
    fn infinite_input_is_bounded() {
        let mut reader = BufReader::with_capacity(32, io::repeat(b'x'));
        assert_eq!(read_bounded_line(&mut reader, 128).unwrap_err().kind(), io::ErrorKind::InvalidData);
    }
    #[test]
    fn counts_utf8_bytes_not_characters() {
        assert!(read_bounded_line(&mut Cursor::new("سلام".as_bytes()), 7).is_err());
        assert_eq!(read_bounded_line(&mut Cursor::new("سلام".as_bytes()), 8).unwrap().as_deref(), Some("سلام"));
    }
    #[test]
    fn rejects_invalid_utf8_without_echoing_input() {
        let error = read_bounded_line(&mut Cursor::new([255, 10]), 10).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert_eq!(error.to_string(), "Maintenance record is not UTF-8");
    }
    #[test]
    fn bare_carriage_return_at_eof_is_preserved() {
        assert_eq!(read_bounded_line(&mut Cursor::new(b"a\r"), 2).unwrap().as_deref(), Some("a\r"));
    }
    #[test]
    fn zero_limit_and_arithmetic_overflow_are_defined() {
        assert_eq!(read_bounded_line(&mut Cursor::new(b"\n"), 0).unwrap(), Some(String::new()));
        assert!(read_bounded_line(&mut Cursor::new(b"a"), 0).is_err());
        assert_eq!(read_bounded_line(&mut io::empty(), usize::MAX).unwrap_err().kind(), io::ErrorKind::InvalidInput);
    }
    #[test]
    fn discovery_output_has_hard_byte_limit() {
        assert_eq!(read_bounded_output(&mut Cursor::new(b"abcd"), 4).unwrap(), b"abcd");
        assert!(read_bounded_output(&mut io::repeat(b'x'), 4).is_err());
        assert!(read_bounded_output(&mut io::empty(), usize::MAX).is_err());
    }
    #[test]
    fn cancellation_is_queued_once() {
        let (sender, receiver) = mpsc::sync_channel(1);
        let mut cancel = Cancellation { sender, requested: false };
        cancel.request().unwrap(); cancel.request().unwrap();
        receiver.try_recv().unwrap(); assert!(receiver.try_recv().is_err());
    }
    #[test]
    fn full_cancellation_queue_does_not_block() {
        let (sender, receiver) = mpsc::sync_channel(1); sender.try_send(()).unwrap();
        let mut cancel = Cancellation { sender, requested: false };
        cancel.request().unwrap(); receiver.try_recv().unwrap(); assert!(receiver.try_recv().is_err());
    }
    #[test]
    fn disconnected_writer_is_uncertain() {
        let (sender, receiver) = mpsc::sync_channel(1); drop(receiver);
        let mut cancel = Cancellation { sender, requested: false };
        assert_eq!(cancel.request().unwrap_err().kind(), io::ErrorKind::BrokenPipe);
    }
    #[test]
    fn blocked_writer_never_blocks_request_or_retry() {
        struct Blocked { entered: mpsc::Sender<()>, release: mpsc::Receiver<()>, done: mpsc::Sender<Vec<u8>> }
        impl Write for Blocked {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                let _ = self.entered.send(()); let _ = self.release.recv();
                let _ = self.done.send(bytes.to_vec()); Ok(bytes.len())
            }
            fn flush(&mut self) -> io::Result<()> { Ok(()) }
        }
        let (entered_tx, entered) = mpsc::channel(); let (release, release_rx) = mpsc::channel(); let (done_tx, done) = mpsc::channel();
        let mut cancel = Cancellation::spawn(Blocked { entered: entered_tx, release: release_rx, done: done_tx }).unwrap();
        cancel.request().unwrap(); entered.recv_timeout(Duration::from_secs(2)).unwrap();
        cancel.request().unwrap(); release.send(()).unwrap();
        assert_eq!(done.recv_timeout(Duration::from_secs(2)).unwrap(), CANCEL_RECORD);
    }
    #[test]
    fn dropping_unused_cancellation_closes_its_writer() {
        struct Closed(mpsc::Sender<()>);
        impl Write for Closed {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> { panic!("Unused cancellation must not write") }
            fn flush(&mut self) -> io::Result<()> { Ok(()) }
        }
        impl Drop for Closed { fn drop(&mut self) { let _ = self.0.send(()); } }
        let (sender, receiver) = mpsc::channel();
        let cancel = Cancellation::spawn(Closed(sender)).unwrap(); drop(cancel);
        receiver.recv_timeout(Duration::from_secs(2)).unwrap();
    }
}
