//! Read only the ownership gate byte; never prefetch the child's stdin payload.
use std::io::{self, Read};

fn read_release(reader: &mut impl Read) -> io::Result<()> {
    let mut gate = [0u8; 1];
    reader.read_exact(&mut gate)?;
    if gate != [1] {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Invalid process ownership gate"));
    }
    Ok(())
}

#[cfg(windows)]
pub fn read_stdin_release() -> io::Result<()> {
    use std::{fs::File, os::windows::io::AsHandle};
    // Stdin's Read implementation uses a global buffered reader. Duplicating
    // only its OS handle avoids consuming bytes intended for the descendant.
    // File performs the one-byte read without a BufReader. The duplicate is
    // closed here; the original inherited stdin handle remains available.
    let stdin = io::stdin();
    let handle = stdin.as_handle().try_clone_to_owned()?;
    let mut input = File::from(handle);
    read_release(&mut input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn leaves_following_json_untouched() {
        let payload = b"{\"requestId\":\"first\"}\n";
        let mut bytes = vec![1]; bytes.extend_from_slice(payload);
        let mut reader = Cursor::new(bytes);
        read_release(&mut reader).unwrap();
        assert_eq!(reader.position(), 1);
        let mut rest = Vec::new(); reader.read_to_end(&mut rest).unwrap();
        assert_eq!(rest, payload);
    }

    #[test]
    fn leaves_unicode_whitespace_and_binary_bytes_untouched() {
        let mut payload = " \t\nسلام — متن\n\n ".as_bytes().to_vec();
        payload.extend_from_slice(&[0, 255, 1, 13, 10]);
        let mut bytes = vec![1]; bytes.extend_from_slice(&payload);
        let mut reader = Cursor::new(bytes);
        read_release(&mut reader).unwrap();
        assert_eq!(&reader.get_ref()[reader.position() as usize..], payload);
    }

    #[test]
    fn eof_never_releases_gate() {
        assert_eq!(read_release(&mut io::empty()).unwrap_err().kind(), io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn wrong_byte_does_not_consume_following_input() {
        let mut reader = Cursor::new(vec![2, 1, 123]);
        assert_eq!(read_release(&mut reader).unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert_eq!(reader.position(), 1);
    }

    #[test]
    fn every_non_release_byte_is_refused() {
        for value in 0..=255u8 {
            if value != 1 { assert!(read_release(&mut Cursor::new(vec![value])).is_err()); }
        }
    }

    #[test]
    fn never_requests_more_than_one_byte() {
        struct OneByte;
        impl Read for OneByte {
            fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
                assert_eq!(output.len(), 1); output[0] = 1; Ok(1)
            }
        }
        read_release(&mut OneByte).unwrap();
    }

    #[test]
    fn interrupted_read_retries_one_byte() {
        struct Interrupted(bool);
        impl Read for Interrupted {
            fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
                assert_eq!(output.len(), 1);
                if !self.0 { self.0 = true; return Err(io::ErrorKind::Interrupted.into()); }
                output[0] = 1; Ok(1)
            }
        }
        read_release(&mut Interrupted(false)).unwrap();
    }
}
